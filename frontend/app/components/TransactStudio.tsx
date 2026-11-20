'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Transaction } from '@mysten/sui/transactions';
import RustThreeOrb from './RustThreeOrb';
import VoiceBarcodeWave from './VoiceBarcodeWave';
import AgentMemoryPanel from './AgentMemoryPanel';
import SpatialConversationStage, { formatTurnClockTime } from './SpatialConversationStage';
import FrostedGrainBackdrop from './FrostedGrainBackdrop';
import {
  ActivePolicySummary,
  CoinPolicySummary,
  checkAgentCallNameAvailability,
  clearGoogleSession,
  delegateSecretToSeal,
  deleteAgentWithPasskey,
  deriveUnifiedSuiNSLabel,
  executeAccountAssetSweep,
  executePendingZkIntent,
  executePolicyBudgetUpdate,
  fetchAccountHistory,
  fetchAccountHoldings,
  fetchAccountPasskeyChallenge,
  fetchPlatformUsers,
  getBackendBaseUrl,
  getStoredGoogleSession,
  GoogleAuthSession,
  isValidPasskeyCredential,
  OnChainIWalletVerification,
  PlatformDirectoryUser,
  prepareAccountAssetSweep,
  preparePolicyBudgetUpdate,
  processGoogleOAuthCallbackHash,
  provisionAgentIWallet,
  recoverPasskeyUserProfile,
  renameAgentUsernameWithPasskey,
  saveAgentVoiceIdentity,
  saveGoogleSession,
  signAccountPasskeyChallenge,
  signSponsoredPasskeyTransaction,
  signSponsoredSweepTransaction,
  startGoogleOAuthRedirect,
  SUINS_PARENT_DOMAIN,
  VaultHoldingSummary,
  verifyIIdentityOnChain,
} from '../lib/googleAuth';
import {
  EncryptedZkBackupFile,
  exportEncryptedKeyBackup,
  importEncryptedKeyBackup,
  loadLocalZkSecret,
  LocalZkSecretRecord,
  PendingZkIntentClient,
  provePendingZkIntentOnDevice,
} from '../lib/zkClient';
import { backendFetch, storeSession } from '../lib/backendFetch';
import { buildCoinCalibrationScale, clampBudgetIncrease } from '../lib/budgetCalibration';
import BudgetCalibrationFader from './BudgetCalibrationFader';
import {
  buildActiveHistoryContext,
  filterHistoryRows,
  matchActiveHistoryVoiceCommand,
  normalizeHistoryPanelData,
  type HistoryFilterTab,
  type HistoryPanelData,
} from '../lib/historyVoiceCommands';
import { useGeminiLiveVoice } from '../lib/useGeminiLiveVoice';

interface ServerStatus {
  authArchitecture?: string;
  custodyMode?: 'user-machine' | 'agent-seal' | 'local-cli' | 'legacy-server';
  requiresClientZkProof?: boolean;
  agentAddress: string;
  passkeyOwnerAddress?: string | null;
  owner?: string | null;
  relayerAddress?: string;
  gasStationSponsorAddress?: string;
  agentSuiBalance?: number;
  agentFormattedSui?: string;
  agentPubKeyBytes: number[];
  launchpadPackageId: string;
  policyObjectId: string;
  hasIWallet?: boolean;
  onChainVerified?: boolean;
  iwalletAgentName?: string | null;
  iwalletSuinsName?: string | null;
  iwalletSuinsSubname?: string | null;
  iwalletSuinsNftId?: string | null;
  iwalletSuinsExplorerUrl?: string | null;
  suinsParentDomain?: string;
  iwalletIdentityId?: string | null;
  iwalletObjectType?: string | null;
  iwalletIdentityHashHex?: string | null;
  activePolicy?: ActivePolicySummary | null;
  authorizedGmail?: string | null;
  fundingRuleNote?: string | null;
  suggestedIWalletName?: string | null;
}

interface TokenTradePoint {
  id: number;
  side: 'SEED' | 'BUY' | 'SELL';
  sui_amount_mist: string;
  reserve_sui_mist: string;
  reserve_token_raw: string;
  price_sui: number;
  tx_digest: string | null;
  trader: string;
  created_at: string;
}

interface EnrichedToken {
  id: number;
  creator_address?: string;
  token_symbol: string;
  token_name: string;
  coin_type: string;
  treasury_cap_id: string | null;
  tunnel_object_id: string | null;
  policy_object_id: string | null;
  graduation_vault_id: string | null;
  cetus_pool_id: string | null;
  last_token_coin_id: string | null;
  publish_digest: string | null;
  tunnel_digest: string | null;
  status: string;
  reserveSui: number;
  reserveSuiMist: string;
  reserveTokens: number;
  spotPriceSui: number;
  marketCapSui: number;
  graduationTargetSui: number;
  graduationProgressPct: number;
  isGraduated: boolean;
  trades: TokenTradePoint[];
  agentTradeSpec: Record<string, unknown>;
}

interface ToolStep {
  tool: string;
  args: Record<string, unknown>;
  result: string;
}

interface ExecutionReceipt {
  type:
    | 'LAUNCH'
    | 'BUY'
    | 'SELL'
    | 'CLOSE'
    | 'GRADUATE'
    | 'POLICY'
    | 'VALIDATION'
    | 'TRANSFER'
    | 'RECEIVE'
    | 'OTHER';
  title: string;
  subtitle: string;
  status: 'CONFIRMED' | 'FAILED';
  timestamp: string;
  summarySteps: string[];
  metrics: Array<{ label: string; value: string }>;
  transactions: Array<{ label: string; digest: string; suiscanUrl: string }>;
  objects: Array<{ label: string; id: string; suiscanUrl?: string }>;
}

interface AgentPortfolioData {
  hasIWallet?: boolean;
  agentName?: string | null;
  suggestedAgentName?: string | null;
  suinsName?: string | null;
  suinsSubname?: string | null;
  suinsUrl?: string;
  passkeyOwnerAddress?: string | null;
  owner?: string | null;
  authorizedGmail?: string | null;
  fundingRuleNote?: string | null;
  message?: string;
  userOwnerAddress?: string;
  identityId?: string;
  identityHashHex?: string;
  agentAddress: string;
  relayerAddress?: string;
  ownerAddress?: string;
  nonce?: number;
  suiscanAccountUrl: string;
  suiscanVaultUrl?: string;
  userAgents?: Array<{
    name: string;
    ownerAddress: string | null;
    identityId: string | null;
    identityHashHex: string;
    budgetCap: string;
    allowRecipients: string[];
  }>;
  allAgents?: Array<{
    name: string;
    ownerAddress: string | null;
    identityId: string | null;
    identityHashHex: string;
    budgetCap: string;
    allowRecipients: string[];
  }>;
  sui: {
    symbol: string;
    coinType: string;
    balanceMist: string;
    stagedMist?: string;
    receivingMist?: string;
    relayerMist?: string;
    balanceSui: number;
    formattedBalance: string;
    coinObjectIds: string[];
  };
  usdc?: {
    symbol: string;
    coinType: string;
    balanceRaw: string;
    stagedRaw: string;
    receivingRaw: string;
    relayerRaw: string;
    formattedBalance: string;
    coinObjectIds: string[];
  };
  tokens: Array<{
    symbol: string;
    name: string;
    coinType: string;
    balanceRaw: string;
    stagedRaw?: string;
    receivingRaw?: string;
    relayerRaw?: string;
    balanceFormatted: string;
    coinObjectIds: string[];
  }>;
  recentTransfers: Array<{
    id: number;
    direction: 'SEND' | 'RECEIVE';
    asset_symbol: string;
    coin_type: string;
    amount_formatted: string;
    amount_raw: string;
    sender_address: string;
    recipient_address: string;
    tx_digest: string | null;
    created_at: string;
  }>;
}

interface ChatMessage {
  id?: string;
  role: 'user' | 'agent';
  text: string;
  timestamp?: string;
  steps?: ToolStep[];
  receipts?: ExecutionReceipt[];
  animateReveal?: boolean;
  fromLiveTool?: boolean;
}

function shortAddr(a?: string): string {
  return a && a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a || '';
}

const PROFILE_SUI_COIN_TYPE = '0x2::sui::SUI';
const PROFILE_USDC_COIN_TYPE =
  '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC';
const PROFILE_DEEP_COIN_TYPE =
  '0x36dbef866a1d79bf7529e268475a7cc1d9742c57d842694462a57216f523cc5c::deep::DEEP';

function formatBudgetCoinNum(val: number): string {
  if (!Number.isFinite(val)) return '0.00';
  if (val >= 1000) return Math.round(val).toLocaleString('en-US');
  if (val >= 100 && Number.isInteger(val)) return val.toLocaleString('en-US');
  return val.toFixed(2);
}

function normalizeCoinTypeKey(coinType?: string | null): string {
  const clean = (coinType || '').trim().toLowerCase();
  const parts = clean.split('::');
  if (parts.length === 3 && parts[0].startsWith('0x')) {
    const addrHex = parts[0].slice(2).replace(/^0+/, '') || '0';
    return `0x${addrHex}::${parts[1]}::${parts[2]}`;
  }
  return clean;
}

const ReceiptCard = React.memo(function ReceiptCard({
  receipt,
  onDismiss,
  onOpenMarket,
}: {
  receipt: ExecutionReceipt;
  onDismiss?: () => void;
  onOpenMarket: () => void;
}) {
  const [copiedField, setCopiedField] = useState('');
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopy = (val: string) => {
    navigator.clipboard.writeText(val);
    setCopiedField(val);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedField(''), 1500);
  };

  return (
    <div
      className="luma-receipt-card"
      style={{
        width: '100%',
        maxWidth: 600,
        boxSizing: 'border-box',
        marginTop: 6,
        background: 'rgba(18, 9, 4, 0.94)',
        border: '1px solid rgba(255, 138, 43, 0.38)',
        borderRadius: 20,
        padding: '15px 17px',
        textAlign: 'left',
        boxShadow: '0 18px 42px rgba(0, 0, 0, 0.6)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.06em',
                padding: '3px 8px',
                borderRadius: 999,
                background: 'rgba(255, 122, 26, 0.18)',
                color: '#ffb366',
                border: '1px solid rgba(255, 138, 43, 0.42)',
              }}
            >
              ✓ {receipt.status} ON SUI TESTNET
            </span>
            <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.48)', fontFamily: 'monospace' }}>
              {receipt.timestamp}
            </span>
          </div>
          <div
            style={{
              fontSize: 14,
              fontWeight: 700,
              color: '#fff7ed',
              marginTop: 6,
              overflowWrap: 'anywhere',
              wordBreak: 'break-word',
            }}
          >
            {receipt.title}
          </div>
          <div
            style={{
              fontSize: 12,
              color: 'rgba(255,255,255,0.65)',
              marginTop: 2,
              lineHeight: 1.4,
              overflowWrap: 'anywhere',
              wordBreak: 'break-word',
            }}
          >
            {receipt.subtitle}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {(receipt.type === 'LAUNCH' || receipt.type === 'BUY' || receipt.type === 'SELL') && (
            <button
              type="button"
              onClick={onOpenMarket}
              style={{
                background: 'rgba(255, 122, 26, 0.18)',
                border: '1px solid rgba(255, 138, 43, 0.42)',
                color: '#ffb366',
                padding: '4px 10px',
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              ◈ Curve
            </button>
          )}
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              style={{
                background: 'rgba(255,255,255,0.06)',
                border: '1px solid rgba(255,255,255,0.12)',
                color: 'rgba(255,255,255,0.65)',
                width: 24,
                height: 24,
                borderRadius: 999,
                fontSize: 11,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
              title="Dismiss Receipt"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {receipt.metrics && receipt.metrics.length > 0 && (
        <div
          className="luma-receipt-metrics"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))',
            gap: 8,
          }}
        >
          {receipt.metrics.map((m, idx) => (
            <div
              key={idx}
              style={{
                background: 'rgba(0, 0, 0, 0.45)',
                border: '1px solid rgba(255,255,255,0.07)',
                borderRadius: 10,
                padding: '7px 10px',
                minWidth: 0,
              }}
            >
              <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.48)' }}>{m.label}</div>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: '#fff7ed',
                  marginTop: 2,
                  overflowWrap: m.value.startsWith('0x') ? 'anywhere' : 'break-word',
                  wordBreak: m.value.startsWith('0x') ? 'break-all' : 'normal',
                }}
              >
                {m.value}
              </div>
            </div>
          ))}
        </div>
      )}

      {receipt.summarySteps && receipt.summarySteps.length > 0 && (
        <div
          style={{
            background: 'rgba(255, 255, 255, 0.03)',
            border: '1px solid rgba(255, 255, 255, 0.07)',
            borderRadius: 12,
            padding: '9px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          {receipt.summarySteps.map((stepText, idx) => (
            <div
              key={idx}
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 7,
                fontSize: 12,
                color: 'rgba(255, 247, 237, 0.85)',
                lineHeight: 1.4,
                minWidth: 0,
              }}
            >
              <span style={{ color: '#ff8a2b', fontWeight: 700, flexShrink: 0 }}>✓</span>
              <span style={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                {stepText}
              </span>
            </div>
          ))}
        </div>
      )}

      {receipt.transactions && receipt.transactions.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {receipt.transactions.map((tx, idx) => (
            <div
              key={idx}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                background: 'rgba(255, 122, 26, 0.1)',
                border: '1px solid rgba(255, 138, 43, 0.28)',
                borderRadius: 10,
                padding: '6px 10px',
                fontSize: 11,
                gap: 8,
                minWidth: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                <span style={{ color: '#ffb366', fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0 }}>
                  {tx.label}:
                </span>
                <code
                  style={{
                    color: '#fff7ed',
                    fontFamily: 'monospace',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    minWidth: 0,
                  }}
                  title={tx.digest}
                >
                  {tx.digest}
                </code>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() => handleCopy(tx.digest)}
                  style={{
                    background: 'rgba(255,255,255,0.08)',
                    border: '1px solid rgba(255,255,255,0.14)',
                    color: '#fff7ed',
                    padding: '2px 7px',
                    borderRadius: 6,
                    fontSize: 10,
                    cursor: 'pointer',
                  }}
                >
                  {copiedField === tx.digest ? '✓' : 'Copy'}
                </button>
                <a
                  href={tx.suiscanUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    color: '#ffb366',
                    fontWeight: 600,
                    textDecoration: 'underline',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Suiscan ↗
                </a>
              </div>
            </div>
          ))}
        </div>
      )}

      {receipt.objects && receipt.objects.length > 0 && (
        <div
          className="luma-receipt-objects"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
            gap: 8,
            paddingTop: 4,
            borderTop: '1px solid rgba(255,255,255,0.07)',
          }}
        >
          {receipt.objects.map((obj, idx) => (
            <div
              key={idx}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                minWidth: 0,
                background: 'rgba(0, 0, 0, 0.42)',
                border: '1px solid rgba(255,255,255,0.06)',
                borderRadius: 8,
                padding: '6px 9px',
                fontSize: 10.5,
              }}
            >
              <span
                style={{
                  color: 'rgba(255,255,255,0.6)',
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={obj.label}
              >
                {obj.label}:
              </span>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  fontFamily: 'monospace',
                  flexShrink: 0,
                }}
              >
                {obj.suiscanUrl ? (
                  <a
                    href={obj.suiscanUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: '#ffb366', textDecoration: 'underline', whiteSpace: 'nowrap' }}
                    title={obj.id}
                  >
                    {shortAddr(obj.id)} ↗
                  </a>
                ) : (
                  <span style={{ color: '#fff7ed', whiteSpace: 'nowrap' }} title={obj.id}>
                    {shortAddr(obj.id)}
                  </span>
                )}
                {obj.id && obj.id.startsWith('0x') && (
                  <button
                    type="button"
                    onClick={() => handleCopy(obj.id)}
                    style={{
                      background: 'rgba(255,255,255,0.08)',
                      border: '1px solid rgba(255,255,255,0.14)',
                      color: '#fff7ed',
                      padding: '1px 6px',
                      borderRadius: 5,
                      fontSize: 9.5,
                      cursor: 'pointer',
                    }}
                    title={`Copy ${obj.id}`}
                  >
                    {copiedField === obj.id ? '✓' : 'Copy'}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

const ComposerBar = React.memo(function ComposerBar({
  audioPermission,
  requestingAudio,
  onRequestAudio,
  onStartVoice,
  onSendPrompt,
  isAuthenticated,
  isLiveActive,
  isStandbyWake,
  isLiveConnecting,
  aiState = 'idle',
  interactionLevel = 0,
  orbPaused = false,
}: {
  audioPermission: 'checking' | 'granted' | 'prompt' | 'denied';
  requestingAudio: boolean;
  onRequestAudio: () => Promise<boolean>;
  onStartVoice: () => void;
  onSendPrompt: (text: string) => void;
  isAuthenticated: boolean;
  isLiveActive?: boolean;
  isStandbyWake?: boolean;
  isLiveConnecting?: boolean;
  aiState?: 'idle' | 'listening' | 'thinking' | 'speaking';
  interactionLevel?: number;
  orbPaused?: boolean;
}) {
  const [chatInput, setChatInput] = useState('');
  const [fileComingSoon, setFileComingSoon] = useState(false);
  const soonTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionSpan, setMentionSpan] = useState<{ start: number; end: number } | null>(null);
  const [mentionUsers, setMentionUsers] = useState<PlatformDirectoryUser[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionError, setMentionError] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const directoryCacheRef = useRef<{ fetchedAt: number; users: PlatformDirectoryUser[] } | null>(
    null
  );

  useEffect(() => {
    return () => {
      if (soonTimerRef.current) clearTimeout(soonTimerRef.current);
    };
  }, []);

  const updateMentionFromValue = useCallback((val: string, caret: number | null) => {
    const pos = caret !== null ? caret : val.length;
    const beforeCaret = val.slice(0, pos);
    const match = beforeCaret.match(/(?:^|[^a-zA-Z0-9._-])@([a-zA-Z0-9._-]*)$/);
    if (!match) {
      setMentionQuery(null);
      setMentionSpan(null);
      return;
    }
    const queryStr = match[1] || '';
    const atStart = beforeCaret.lastIndexOf('@');
    setMentionQuery(queryStr);
    setMentionSpan({ start: atStart, end: pos });
    setMentionIndex(0);
  }, []);

  const loadDirectory = useCallback(async (force = false) => {
    const now = Date.now();
    if (
      !force &&
      directoryCacheRef.current &&
      directoryCacheRef.current.users.length > 0 &&
      now - directoryCacheRef.current.fetchedAt < 20_000
    ) {
      setMentionUsers(directoryCacheRef.current.users);
      setMentionError(null);
      return;
    }
    setMentionLoading(true);
    setMentionError(null);
    try {
      const res = await fetchPlatformUsers();
      if (res.users.length > 0) {
        directoryCacheRef.current = { fetchedAt: Date.now(), users: res.users };
      }
      setMentionUsers(res.users);
    } catch (err) {
      setMentionError(err instanceof Error ? err.message : 'Unable to load on-chain users');
    } finally {
      setMentionLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDirectory(true);
  }, [isAuthenticated, loadDirectory]);

  useEffect(() => {
    if (mentionQuery !== null) {
      void loadDirectory(false);
    }
  }, [mentionQuery, loadDirectory]);

  const filteredMentionUsers = React.useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.trim().toLowerCase();
    const base = !q
      ? mentionUsers
      : mentionUsers.filter(
          (u) =>
            u.username.includes(q) ||
            u.domain.includes(q) ||
            (u.callName || '').toLowerCase().includes(q)
        );
    return [...base].sort((a, b) => {
      if (a.isSelf !== b.isSelf) return a.isSelf ? 1 : -1;
      if (q) {
        const aPrefix = a.username.startsWith(q) ? 0 : 1;
        const bPrefix = b.username.startsWith(q) ? 0 : 1;
        if (aPrefix !== bPrefix) return aPrefix - bPrefix;
      }
      return a.username.localeCompare(b.username);
    });
  }, [mentionQuery, mentionUsers]);

  const insertMentionUser = useCallback(
    (userItem: PlatformDirectoryUser) => {
      if (!mentionSpan) return;
      const before = chatInput.slice(0, mentionSpan.start);
      const after = chatInput.slice(mentionSpan.end);
      const inserted = `${userItem.handle} `;
      const nextVal = `${before}${inserted}${after.replace(/^\s+/, '')}`;
      const nextCaret = before.length + inserted.length;
      setChatInput(nextVal);
      setMentionQuery(null);
      setMentionSpan(null);
      requestAnimationFrame(() => {
        if (inputRef.current) {
          inputRef.current.focus();
          inputRef.current.setSelectionRange(nextCaret, nextCaret);
        }
      });
    },
    [chatInput, mentionSpan]
  );

  const mentionOpen = mentionQuery !== null;

  return (
    <form
      ref={formRef}
      className="luma-composer"
      onSubmit={async (e) => {
        e.preventDefault();
        if (mentionOpen && filteredMentionUsers.length > 0) {
          const picked = filteredMentionUsers[mentionIndex] || filteredMentionUsers[0];
          if (picked) {
            insertMentionUser(picked);
            return;
          }
        }
        if (!chatInput.trim()) {
          return;
        }
        const v = chatInput;
        setChatInput('');
        setMentionQuery(null);
        setMentionSpan(null);
        onSendPrompt(v);
      }}
      style={{
        width: '100%',
        maxWidth: 560,
        flexShrink: 0,
        zIndex: 35,
        background:
          'linear-gradient(180deg, rgba(24, 10, 4, 0.92) 0%, rgba(10, 4, 1, 0.98) 100%)',
        border: '1px solid rgba(255, 165, 90, 0.18)',
        borderRadius: 26,
        padding: '16px 16px 12px',
        boxShadow: '0 22px 54px rgba(0, 0, 0, 0.65)',
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        boxSizing: 'border-box',
        position: 'relative',
      }}
    >
      {mentionOpen && (
        <div
          role="listbox"
          aria-label="On-chain platform users"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 'calc(100% + 10px)',
            background: 'linear-gradient(180deg, rgba(22, 11, 5, 0.97) 0%, rgba(10, 5, 2, 0.99) 100%)',
            border: '1px solid rgba(255, 165, 90, 0.35)',
            borderRadius: 18,
            padding: 10,
            boxShadow: '0 22px 60px rgba(0, 0, 0, 0.78)',
            backdropFilter: 'blur(12px)',
            zIndex: 80,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            maxHeight: 'min(260px, 42dvh)',
            overflowY: 'auto',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '2px 6px 4px',
              borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
              fontSize: 10.5,
              color: '#fdba74',
              fontWeight: 700,
              letterSpacing: '0.06em',
            }}
          >
            <span>ON-CHAIN PLATFORM USERS (.{SUINS_PARENT_DOMAIN})</span>
            <span style={{ color: '#94a3b8', fontWeight: 500 }}>
              {mentionLoading ? 'Verifying on-chain...' : `${filteredMentionUsers.length} verified`}
            </span>
          </div>

          {mentionError ? (
            <div style={{ fontSize: 11.5, color: '#fda4af', padding: '6px 8px' }}>
              {mentionError}
            </div>
          ) : mentionLoading && filteredMentionUsers.length === 0 ? (
            <div style={{ fontSize: 11.5, color: '#cbd5e1', padding: '8px 8px' }}>
              Loading on-chain SuiNS users...
            </div>
          ) : filteredMentionUsers.length === 0 ? (
            <div style={{ fontSize: 11.5, color: '#94a3b8', padding: '8px 8px' }}>
              No on-chain verified user matching @{mentionQuery || ''} found.
            </div>
          ) : (
            filteredMentionUsers.map((u, idx) => {
              const active = idx === mentionIndex;
              const initial = (u.username[0] || '?').toUpperCase();
              return (
                <button
                  key={u.domain}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setMentionIndex(idx)}
                  onMouseDown={(ev) => {
                    ev.preventDefault();
                    insertMentionUser(u);
                  }}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '8px 10px',
                    borderRadius: 12,
                    border: active
                      ? '1px solid rgba(255, 148, 41, 0.5)'
                      : '1px solid transparent',
                    background: active ? 'rgba(255, 148, 41, 0.14)' : 'rgba(255, 255, 255, 0.02)',
                    color: '#fff7ed',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <div
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: '50%',
                        flexShrink: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 13,
                        fontWeight: 700,
                        color: '#fff7ed',
                        background: u.isSelf
                          ? 'linear-gradient(135deg, rgba(148, 163, 184, 0.28), rgba(71, 85, 105, 0.42))'
                          : 'linear-gradient(135deg, #ff9429 0%, #e04f00 100%)',
                        border: '1px solid rgba(255, 255, 255, 0.16)',
                      }}
                    >
                      {initial}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 13.5, fontWeight: 700, color: '#ffedd5' }}>
                          {u.handle}
                        </span>
                        <span
                          title="Verified on-chain SuiNS subdomain"
                          style={{
                            width: 14,
                            height: 14,
                            borderRadius: '50%',
                            background: '#10b981',
                            color: '#04120c',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: 9.5,
                            fontWeight: 800,
                            lineHeight: 1,
                          }}
                        >
                          ✓
                        </span>
                        <span
                          style={{
                            fontSize: 11,
                            fontFamily: 'monospace',
                            color: '#34d399',
                            background: 'rgba(16, 185, 129, 0.12)',
                            border: '1px solid rgba(52, 211, 153, 0.28)',
                            borderRadius: 999,
                            padding: '1px 7px',
                          }}
                        >
                          {u.domain}
                        </span>
                        {u.isSelf && (
                          <span style={{ fontSize: 10, color: '#94a3b8' }}>(You)</span>
                        )}
                      </div>
                      <span style={{ fontSize: 10.5, color: '#94a3b8', fontFamily: 'monospace' }}>
                        {u.spelled}
                      </span>
                    </div>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-end',
                      flexShrink: 0,
                    }}
                  >
                    <span style={{ fontSize: 10.5, fontFamily: 'monospace', color: '#cbd5e1' }}>
                      {u.identityId.slice(0, 6)}…{u.identityId.slice(-4)}
                    </span>
                    <span style={{ fontSize: 9.5, color: '#34d399', fontWeight: 600 }}>
                      On-Chain
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      )}

      {audioPermission === 'denied' && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            background: 'rgba(255, 138, 43, 0.14)',
            border: '1px solid rgba(255, 138, 43, 0.38)',
            borderRadius: 16,
            padding: '9px 12px',
            fontSize: 12,
            color: '#ffd8b0',
          }}
        >
          <span style={{ lineHeight: 1.35 }}>
            {audioPermission === 'denied'
              ? 'Microphone permission blocked. Allow audio access in your browser settings to use the audio field.'
              : 'Authorize microphone access to use the audio & voice field.'}
          </span>
          <button
            type="button"
            onClick={() => onRequestAudio()}
            disabled={requestingAudio}
            style={{
              background: 'linear-gradient(135deg, #ff9429 0%, #e04f00 100%)',
              border: '1px solid rgba(255, 214, 165, 0.5)',
              color: '#ffffff',
              borderRadius: 999,
              padding: '6px 13px',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            {requestingAudio ? 'Requesting...' : 'Authorize Audio'}
          </button>
        </div>
      )}

      <input
        ref={inputRef}
        value={chatInput}
        onClick={(e) => {
          updateMentionFromValue(e.currentTarget.value, e.currentTarget.selectionStart);
        }}
        onSelect={(e) => {
          updateMentionFromValue(e.currentTarget.value, e.currentTarget.selectionStart);
        }}
        onBlur={(e) => {
          const next = e.relatedTarget as Node | null;
          if (!next || !formRef.current?.contains(next)) {
            setMentionQuery(null);
            setMentionSpan(null);
          }
        }}
        onKeyUp={(e) => {
          updateMentionFromValue(e.currentTarget.value, e.currentTarget.selectionStart);
        }}
        onKeyDown={(e) => {
          if (!mentionOpen) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            setMentionQuery(null);
            setMentionSpan(null);
            return;
          }
          if (filteredMentionUsers.length === 0) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setMentionIndex((i) => (i + 1) % filteredMentionUsers.length);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setMentionIndex((i) => (i - 1 + filteredMentionUsers.length) % filteredMentionUsers.length);
          } else if (e.key === 'Tab' || e.key === 'Enter') {
            const picked = filteredMentionUsers[mentionIndex] || filteredMentionUsers[0];
            if (picked) {
              e.preventDefault();
              insertMentionUser(picked);
            }
          }
        }}
        onChange={(e) => {
          const next = e.target.value;
          setChatInput(next);
          updateMentionFromValue(next, e.target.selectionStart);
        }}
        placeholder={`Type @ to pick a .${SUINS_PARENT_DOMAIN} user (e.g. send 30 SUI to @david)`}
        style={{
          width: '100%',
          background: 'transparent',
          border: 'none',
          color: '#fff7ed',
          fontSize: 14.5,
          outline: 'none',
          cursor: 'text',
          opacity: 1,
        }}
      />

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, position: 'relative' }}>
          <button
            type="button"
            onClick={() => {
              setFileComingSoon(true);
              if (soonTimerRef.current) clearTimeout(soonTimerRef.current);
              soonTimerRef.current = setTimeout(() => setFileComingSoon(false), 2400);
            }}
            style={{
              width: 36,
              height: 36,
              borderRadius: '50%',
              background: 'rgba(255, 255, 255, 0.06)',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              color: 'rgba(255, 247, 237, 0.78)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              overflow: 'hidden',
            }}
            title="Attach file (Coming soon)"
          >
            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
              attachment
            </span>
          </button>

          {fileComingSoon && (
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 500,
                padding: '5px 12px',
                borderRadius: 999,
                background: 'rgba(255, 138, 43, 0.18)',
                border: '1px solid rgba(255, 138, 43, 0.42)',
                color: '#ffb366',
                whiteSpace: 'nowrap',
              }}
            >
              Coming soon
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {(() => {
            const showDuplexOrb = Boolean(
              isLiveActive ||
                aiState === 'listening' ||
                aiState === 'speaking' ||
                aiState === 'thinking'
            );
            return (
              <button
                type="button"
                disabled={isLiveConnecting}
                onClick={() => onStartVoice()}
                style={{
                  width: 38,
                  height: 38,
                  padding: 0,
                  borderRadius: '50%',
                  background: showDuplexOrb
                    ? 'rgba(255, 247, 237, 0.04)'
                    : isLiveConnecting
                      ? 'rgba(251, 191, 36, 0.22)'
                      : chatInput.trim()
                        ? 'rgba(255, 255, 255, 0.08)'
                        : 'linear-gradient(135deg, #ff9429 0%, #e04f00 100%)',
                  border: showDuplexOrb
                    ? '1px solid rgba(255, 214, 165, 0.22)'
                    : isLiveConnecting
                      ? '1px solid rgba(251, 191, 36, 0.55)'
                      : chatInput.trim()
                        ? '1px solid rgba(255, 214, 165, 0.24)'
                        : '1px solid rgba(255, 214, 165, 0.5)',
                  boxShadow: showDuplexOrb
                    ? 'none'
                    : !chatInput.trim() && !isLiveConnecting
                      ? '0 0 20px rgba(255, 122, 0, 0.55)'
                      : 'none',
                  color: '#ffffff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: isLiveConnecting ? 'wait' : 'pointer',
                  flexShrink: 0,
                  position: 'relative',
                  overflow: showDuplexOrb ? 'visible' : 'hidden',
                  transition: 'background 0.22s ease, border-color 0.22s ease, box-shadow 0.22s ease',
                }}
                title={
                  isLiveConnecting
                    ? 'Connecting Gemini Live…'
                    : showDuplexOrb
                      ? 'Live Voice Duplex Active — Click to Pause into Standby'
                      : isStandbyWake
                        ? 'Standby (Hands-Free Wake Active) — Say your subdomain name or click to wake'
                        : 'Start Gemini Live Voice'
                }
              >
                {showDuplexOrb ? (
                  <span
                    aria-hidden="true"
                    style={{
                      width: 34,
                      height: 34,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      pointerEvents: 'none',
                    }}
                  >
                    <RustThreeOrb
                      aiState={aiState}
                      audioLevel={interactionLevel}
                      size={34}
                      keepSphereVisible={true}
                      paused={orbPaused}
                    />
                  </span>
                ) : (
                  <span className="material-symbols-rounded" style={{ fontSize: 19 }}>
                    {isLiveConnecting ? 'hourglass_top' : 'mic'}
                  </span>
                )}
              </button>
            );
          })()}

          {chatInput.trim() && (
            <button
              type="submit"
              style={{
                width: 38,
                height: 38,
                borderRadius: '50%',
                background: 'linear-gradient(135deg, #ff9429 0%, #e04f00 100%)',
                border: '1px solid rgba(255, 214, 165, 0.5)',
                boxShadow: '0 0 20px rgba(255, 122, 0, 0.55)',
                color: '#ffffff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
                overflow: 'hidden',
              }}
              title="Send message"
            >
              <span className="material-symbols-rounded" style={{ fontSize: 19 }}>
                arrow_upward
              </span>
            </button>
          )}
        </div>
      </div>
    </form>
  );
});

type VoiceGenderChoice = 'feminine' | 'masculine';
type GeminiVoiceNameChoice =
  | 'Aoede'
  | 'Kore'
  | 'Leda'
  | 'Zephyr'
  | 'Charon'
  | 'Orus'
  | 'Fenrir'
  | 'Puck';
type DictionStyleChoice =
  | 'conversational'
  | 'articulate_executive'
  | 'eloquent_refined'
  | 'concise_direct'
  | 'warm_casual';
type AccentLocaleChoice = 'en-US' | 'en-GB' | 'en-AU' | 'en-NG';

interface UserVoicePersonaClient {
  gender: VoiceGenderChoice;
  voiceName: GeminiVoiceNameChoice;
  diction: DictionStyleChoice;
  accentLocale: AccentLocaleChoice;
  customPersona: string;
}

const VOICE_OPTIONS_CATALOG: Array<{
  voiceName: GeminiVoiceNameChoice;
  gender: VoiceGenderChoice;
  label: string;
  tagline: string;
}> = [
  { voiceName: 'Aoede', gender: 'feminine', label: 'Aoede', tagline: 'Warm, melodic & poised' },
  { voiceName: 'Kore', gender: 'feminine', label: 'Kore', tagline: 'Crisp, composed & executive' },
  { voiceName: 'Leda', gender: 'feminine', label: 'Leda', tagline: 'Gentle, calm & articulate' },
  { voiceName: 'Zephyr', gender: 'feminine', label: 'Zephyr', tagline: 'Bright, upbeat & agile' },
  { voiceName: 'Charon', gender: 'masculine', label: 'Charon', tagline: 'Deep, grounded baritone' },
  { voiceName: 'Orus', gender: 'masculine', label: 'Orus', tagline: 'Calm, executive masculine' },
  { voiceName: 'Fenrir', gender: 'masculine', label: 'Fenrir', tagline: 'Resonant, bold & commanding' },
  { voiceName: 'Puck', gender: 'masculine', label: 'Puck', tagline: 'Crisp, lively & conversational' },
];

const DICTION_OPTIONS_CATALOG: Array<{
  id: DictionStyleChoice;
  label: string;
  tagline: string;
}> = [
  { id: 'conversational', label: 'Natural & Conversational', tagline: 'Smooth, effortless everyday English' },
  { id: 'articulate_executive', label: 'Articulate & Executive', tagline: 'Polished private-banker precision' },
  { id: 'eloquent_refined', label: 'Eloquent & Refined', tagline: 'Measured cadence & elevated diction' },
  { id: 'concise_direct', label: 'Concise & Direct', tagline: 'Ultra-brief, zero-filler clarity' },
  { id: 'warm_casual', label: 'Warm & Friendly', tagline: 'Approachable, relaxed & personable' },
];

const ACCENT_OPTIONS_CATALOG: Array<{
  id: AccentLocaleChoice;
  label: string;
}> = [
  { id: 'en-US', label: 'US English' },
  { id: 'en-GB', label: 'British English' },
  { id: 'en-AU', label: 'Australian English' },
  { id: 'en-NG', label: 'Nigerian English' },
];

const DEFAULT_VOICE_PERSONA_CLIENT: UserVoicePersonaClient = {
  gender: 'feminine',
  voiceName: 'Aoede',
  diction: 'conversational',
  accentLocale: 'en-US',
  customPersona: '',
};

export default function TransactStudio({
  initialView = 'hub',
}: {
  initialView?: 'hub' | 'voice' | 'chat';
}) {
  const router = useRouter();
  const [authSession, setAuthSession] = useState<GoogleAuthSession | null>(null);
  const [onChainIWallet, setOnChainIWallet] = useState<OnChainIWalletVerification | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [voicePersona, setVoicePersona] = useState<UserVoicePersonaClient>(DEFAULT_VOICE_PERSONA_CLIENT);
  const [savingVoicePersona, setSavingVoicePersona] = useState(false);
  const [voicePersonaStatus, setVoicePersonaStatus] = useState<string | null>(null);
  const reconnectPersonaRef = useRef<((previewPrompt?: string) => Promise<boolean>) | null>(null);
  const [agentCallNameInput, setAgentCallNameInput] = useState('');
  const [agentPronunciationInput, setAgentPronunciationInput] = useState('');
  const [recordingPronunciation, setRecordingPronunciation] = useState(false);
  const [editingAgentVoiceModal, setEditingAgentVoiceModal] = useState(false);
  const [onboardingBusy, setOnboardingBusy] = useState(false);
  const [onboardingStep, setOnboardingStep] = useState<string | null>(null);
  const [onboardingError, setOnboardingError] = useState<string | null>(null);
  const [nameAvailability, setNameAvailability] = useState<{
    status: 'idle' | 'checking' | 'available' | 'taken';
    checkedLabel: string;
    reason: string;
    verifiedOnChain?: boolean;
    suinsExplorerUrl?: string | null;
  }>({ status: 'idle', checkedLabel: '', reason: '' });
  const [renamePasskeyChallenge, setRenamePasskeyChallenge] = useState<{
    challengeToken: string;
    challengeMessage: string;
  } | null>(null);
  const [deleteAgentModalOpen, setDeleteAgentModalOpen] = useState(false);
  const [deleteVaultLoading, setDeleteVaultLoading] = useState(false);
  const [deleteVaultHoldings, setDeleteVaultHoldings] = useState<VaultHoldingSummary[]>([]);
  const [deletePasskeyChallenge, setDeletePasskeyChallenge] = useState<{
    challengeToken: string;
    challengeMessage: string;
  } | null>(null);
  const [sweepDestinationInput, setSweepDestinationInput] = useState('');
  const [preparedSweep, setPreparedSweep] = useState<{
    empty: boolean;
    destinationAddress: string;
    assets: VaultHoldingSummary[];
    sweepTicket: string | null;
    txBytesBase64: string | null;
  } | null>(null);
  const [sweepBusy, setSweepBusy] = useState(false);
  const [deleteAgentBusy, setDeleteAgentBusy] = useState(false);
  const [resetPasskeyOnDelete, setResetPasskeyOnDelete] = useState(false);
  const [deleteAgentError, setDeleteAgentError] = useState<string | null>(null);

  // On-Device Poseidon Custody & Two-Phase Groth16 Proving State
  const [pendingZkIntents, setPendingZkIntents] = useState<PendingZkIntentClient[]>([]);
  const [pendingConfirmation, setPendingConfirmation] = useState<{
    handle: string;
    domain: string;
    spelledLetters: string;
    spelledSpeech: string;
    targetAddress: string;
    asset: string;
    amount: string;
    exactMatch: boolean;
  } | null>(null);
  const [autoProveInBrowser, setAutoProveInBrowser] = useState<boolean>(true);
  const [provingIntentId, setProvingIntentId] = useState<string | null>(null);
  const [intentProveError, setIntentProveError] = useState<string | null>(null);
  const [localZkSecretStatus, setLocalZkSecretStatus] = useState<{
    checked: boolean;
    hasLocalSecret: boolean;
    identityHashHex: string | null;
  }>({ checked: false, hasLocalSecret: false, identityHashHex: null });
  const [backupPassphrase, setBackupPassphrase] = useState<string>('');
  const [backupStatusMsg, setBackupStatusMsg] = useState<string | null>(null);
  const [delegatingSeal, setDelegatingSeal] = useState<boolean>(false);
  const [rotatingVault, setRotatingVault] = useState<boolean>(false);

  const [showMainStudio] = useState(true);
  const [studioView, setStudioView] = useState<'hub' | 'voice' | 'chat'>(initialView);
  const [lumaVolume, setLumaVolume] = useState<number>(54);

  const navigateView = (target: 'hub' | 'voice' | 'chat') => {
    setStudioView(target);
    const route = target === 'hub' ? '/' : target === 'voice' ? '/voice' : '/chat';
    router.push(route);
  };
  const [activeDrawer, setActiveDrawer] = useState<
    'none' | 'seal' | 'launch' | 'market' | 'wallet' | 'logs'
  >('none');
  const [serverStatus, setServerStatus] = useState<ServerStatus | null>(null);
  const [syncedPolicyId, setSyncedPolicyId] = useState<string>('');
  const [maxBudgetSui, setMaxBudgetSui] = useState<string>('0.5');
  const [signingPolicy, setSigningPolicy] = useState(false);
  const [profileHoldings, setProfileHoldings] = useState<VaultHoldingSummary[]>([]);
  const [profileHoldingsLoading, setProfileHoldingsLoading] = useState(false);
  const [coinPolicies, setCoinPolicies] = useState<CoinPolicySummary[]>([]);
  const [selectedPolicyCoinType, setSelectedPolicyCoinType] = useState<string>('0x2::sui::SUI');
  const [budgetDraftSui, setBudgetDraftSui] = useState<number>(0.5);
  const [preparedPolicyBudget, setPreparedPolicyBudget] = useState<{
    coinType: string;
    symbol: string;
    budgetCapAmount: number;
    policyTicket: string;
    txBytesBase64: string;
  } | null>(null);
  const [preparingPolicyBudget, setPreparingPolicyBudget] = useState(false);
  const [applyingPolicyBudget, setApplyingPolicyBudget] = useState(false);
  const [policyBudgetError, setPolicyBudgetError] = useState<string | null>(null);
  const [policyBudgetSuccess, setPolicyBudgetSuccess] = useState<string | null>(null);
  const [walletSuiBalance, setWalletSuiBalance] = useState<string | null>(null);
  const [loadingBalance, setLoadingBalance] = useState(false);

  // Agent Send & Receive Wallet State
  const [walletTab, setWalletTab] = useState<'send' | 'receive'>('send');
  const [agentPortfolio, setAgentPortfolio] = useState<AgentPortfolioData | null>(null);
  const [transferAsset, setTransferAsset] = useState<string>('SUI');
  const [transferAmount, setTransferAmount] = useState<string>('0.05');
  const [transferRecipient, setTransferRecipient] = useState<string>('');
  const [enforceTransferSeal, setEnforceTransferSeal] = useState<boolean>(true);
  const [sendingAsset, setSendingAsset] = useState<boolean>(false);
  const [depositAsset, setDepositAsset] = useState<string>('SUI');
  const [depositAmount, setDepositAmount] = useState<string>('0.1');
  const [depositingAsset, setDepositingAsset] = useState<boolean>(false);
  const [stagingReceived, setStagingReceived] = useState<boolean>(false);
  const [newBotNameInput, setNewBotNameInput] = useState<string>('');
  const [provisioningBot, setProvisioningBot] = useState<boolean>(false);

  // Strict On-Chain Verified IIdentityV2 Resolution
  const verifiedIdentityId: string | null =
    (onChainIWallet?.onChainVerified ? onChainIWallet.address : null) ||
    (agentPortfolio?.hasIWallet && agentPortfolio?.identityId ? agentPortfolio.identityId : null) ||
    (serverStatus?.onChainVerified && serverStatus?.iwalletIdentityId
      ? serverStatus.iwalletIdentityId
      : null) ||
    (authSession?.onChainVerified && authSession?.iwalletIdentityId
      ? authSession.iwalletIdentityId
      : null);
  const hasVerifiedPasskey = isValidPasskeyCredential(authSession);
  const verifiedPasskeyOwner: string | null =
    (hasVerifiedPasskey ? authSession?.passkeyAddress : null) ||
    onChainIWallet?.owner ||
    agentPortfolio?.owner ||
    agentPortfolio?.passkeyOwnerAddress ||
    serverStatus?.owner ||
    serverStatus?.passkeyOwnerAddress ||
    null;
  const currentAccount: { address: string } | null = verifiedIdentityId
    ? { address: verifiedIdentityId }
    : null;
  const effectiveUserAddress = verifiedIdentityId;
  const effectiveGmail = authSession?.gmail || null;

  const activePolicyInfo =
    onChainIWallet?.activePolicy || authSession?.activePolicy || serverStatus?.activePolicy || null;
  const vaultSuiNum =
    agentPortfolio?.sui?.balanceSui ??
    onChainIWallet?.sui ??
    Number(serverStatus?.agentSuiBalance ?? 0);

  // Live Token Market & Bonding Curve Graph State
  const [tokens, setTokens] = useState<EnrichedToken[]>([]);

  const coinPolicyByKey = React.useMemo(() => {
    const map = new Map<string, CoinPolicySummary>();
    for (const cp of coinPolicies) {
      map.set(normalizeCoinTypeKey(cp.coinType), cp);
    }
    return map;
  }, [coinPolicies]);

  const selectablePolicyCoins = React.useMemo(() => {
    const map = new Map<
      string,
      {
        symbol: string;
        name: string;
        coinType: string;
        decimals: number;
        numericBalance: number;
        formattedBalance: string;
        hasHolding: boolean;
        hasDedicatedPolicy: boolean;
      }
    >();

    const addCoin = (entry: {
      symbol: string;
      name?: string;
      coinType: string;
      decimals?: number;
      numericBalance?: number;
      formattedBalance?: string;
      hasHolding?: boolean;
    }) => {
      const k = normalizeCoinTypeKey(entry.coinType);
      if (!k) return;
      const existing = map.get(k);
      const sym = (entry.symbol || existing?.symbol || 'TOKEN').toUpperCase();
      const decimals =
        entry.decimals ??
        existing?.decimals ??
        (sym === 'USDC' || sym === 'DBUSDC' || sym === 'DEEP' ? 6 : 9);
      const numBal = entry.numericBalance ?? existing?.numericBalance ?? 0;
      const fmtBal =
        entry.formattedBalance ||
        existing?.formattedBalance ||
        `${formatBudgetCoinNum(numBal)} ${sym}`;
      map.set(k, {
        symbol: sym,
        name: entry.name || existing?.name || sym,
        coinType: entry.coinType || existing?.coinType || '',
        decimals,
        numericBalance: numBal,
        formattedBalance: fmtBal,
        hasHolding: Boolean(entry.hasHolding || existing?.hasHolding || numBal > 0),
        hasDedicatedPolicy:
          k === normalizeCoinTypeKey(PROFILE_SUI_COIN_TYPE) || coinPolicyByKey.has(k),
      });
    };

    addCoin({
      symbol: 'SUI',
      name: 'Sui Native',
      coinType: agentPortfolio?.sui?.coinType || PROFILE_SUI_COIN_TYPE,
      decimals: 9,
      numericBalance: vaultSuiNum,
      formattedBalance:
        agentPortfolio?.sui?.formattedBalance || `${Number(vaultSuiNum || 0).toFixed(4)} SUI`,
      hasHolding: true,
    });

    const usdcBal = Number(BigInt(agentPortfolio?.usdc?.balanceRaw || '0')) / 1_000_000;
    addCoin({
      symbol: 'USDC',
      name: 'USD Coin (Testnet)',
      coinType: agentPortfolio?.usdc?.coinType || PROFILE_USDC_COIN_TYPE,
      decimals: 6,
      numericBalance: usdcBal,
      formattedBalance: agentPortfolio?.usdc?.formattedBalance || '0.00 USDC',
      hasHolding: usdcBal > 0,
    });

    addCoin({
      symbol: 'DEEP',
      name: 'DeepBook Token',
      coinType: PROFILE_DEEP_COIN_TYPE,
      decimals: 6,
      numericBalance: 0,
      formattedBalance: '0.00 DEEP',
      hasHolding: false,
    });

    for (const tok of agentPortfolio?.tokens || []) {
      let rawSum = 0n;
      try {
        rawSum = BigInt(tok.stagedRaw || '0') + BigInt(tok.receivingRaw || '0');
      } catch {
        rawSum = 0n;
      }
      const num = Number(rawSum) / 1e9;
      addCoin({
        symbol: tok.symbol,
        name: tok.name || tok.symbol,
        coinType: tok.coinType,
        decimals: 9,
        numericBalance: num,
        formattedBalance: tok.balanceFormatted,
        hasHolding: num > 0,
      });
    }

    for (const h of profileHoldings) {
      const dec = h.decimals ?? 9;
      let rawSum = 0n;
      try {
        rawSum = BigInt(h.totalRaw || '0');
      } catch {
        rawSum = 0n;
      }
      const num = Number(rawSum) / Math.pow(10, dec);
      addCoin({
        symbol: h.symbol,
        name: h.name || h.symbol,
        coinType: h.coinType,
        decimals: dec,
        numericBalance: num,
        formattedBalance: h.formattedBalance,
        hasHolding: num > 0,
      });
    }

    for (const cp of coinPolicies) {
      addCoin({
        symbol: cp.symbol,
        name: cp.name || cp.symbol,
        coinType: cp.coinType,
        decimals: cp.decimals,
      });
    }

    for (const t of tokens) {
      if (t.coin_type) {
        addCoin({
          symbol: t.token_symbol,
          name: t.token_name || t.token_symbol,
          coinType: t.coin_type,
          decimals: 9,
        });
      }
    }

    return Array.from(map.values());
  }, [agentPortfolio, coinPolicies, coinPolicyByKey, profileHoldings, tokens, vaultSuiNum]);

  const selectedCoinKey = normalizeCoinTypeKey(selectedPolicyCoinType);
  const selectedPolicyCoin =
    selectablePolicyCoins.find((c) => normalizeCoinTypeKey(c.coinType) === selectedCoinKey) ||
    selectablePolicyCoins[0];
  const isSelectedCoinSui =
    normalizeCoinTypeKey(selectedPolicyCoin?.coinType) === normalizeCoinTypeKey(PROFILE_SUI_COIN_TYPE);
  const selectedDedicatedPolicy = isSelectedCoinSui
    ? null
    : coinPolicyByKey.get(normalizeCoinTypeKey(selectedPolicyCoin?.coinType)) || null;
  const hasSelectedCoinDedicatedPolicy = isSelectedCoinSui || Boolean(selectedDedicatedPolicy);

  const currentPolicyCapSui = isSelectedCoinSui
    ? Number(activePolicyInfo?.budgetCapSui ?? 0.5)
    : Number(selectedDedicatedPolicy?.budgetCapHuman ?? 0);
  const currentPolicySpentSui = isSelectedCoinSui
    ? Number(activePolicyInfo?.amountSpentSui ?? 0)
    : Number(selectedDedicatedPolicy?.amountSpentHuman ?? 0);
  const currentPolicyRemainingSui = isSelectedCoinSui
    ? activePolicyInfo
      ? Math.max(0, Number(BigInt(activePolicyInfo.remainingMist || '0')) / 1_000_000_000)
      : currentPolicyCapSui
    : selectedDedicatedPolicy
    ? Math.max(0, Number(selectedDedicatedPolicy.remainingHuman ?? 0))
    : 0;
  const isPolicyExpired = isSelectedCoinSui
    ? Boolean(activePolicyInfo?.isExpired)
    : Boolean(selectedDedicatedPolicy?.isExpired);
  const selectedCoinVaultBalance = Number(selectedPolicyCoin?.numericBalance ?? vaultSuiNum ?? 0);

  const budgetCalibrationScale = React.useMemo(
    () =>
      buildCoinCalibrationScale({
        symbol: selectedPolicyCoin?.symbol || 'SUI',
        currentCap: currentPolicyCapSui,
        hasDedicatedPolicy: hasSelectedCoinDedicatedPolicy,
        vaultBalance: selectedCoinVaultBalance,
      }),
    [
      selectedPolicyCoin?.symbol,
      currentPolicyCapSui,
      hasSelectedCoinDedicatedPolicy,
      selectedCoinVaultBalance,
    ]
  );

  const canSubmitPolicyBudget = Boolean(
    authSession?.passkeyPublicKey &&
      !applyingPolicyBudget &&
      (isSelectedCoinSui
        ? budgetDraftSui > currentPolicyCapSui + 0.0001 ||
          currentPolicySpentSui > 0 ||
          isPolicyExpired ||
          !activePolicyInfo
        : !hasSelectedCoinDedicatedPolicy ||
          budgetDraftSui > currentPolicyCapSui + 0.0001 ||
          currentPolicySpentSui > 0 ||
          isPolicyExpired)
  );
  const [selectedTokenSymbol, setSelectedTokenSymbol] = useState<string>('');
  const [chartTab, setChartTab] = useState<'curve' | 'history' | 'agent-api'>('curve');
  const [tradeAmountSui, setTradeAmountSui] = useState<string>('0.05');
  const [tradingAction, setTradingAction] = useState<string | null>(null);
  const [copiedSpec, setCopiedSpec] = useState(false);
  const [onlyMyAddress, setOnlyMyAddress] = useState(true);

  // Step 4: Launch Form State (No hardcoded defaults)
  const [tokenSymbol, setTokenSymbol] = useState('');
  const [tokenName, setTokenName] = useState('');
  const [tokenDesc, setTokenDesc] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [fundingAmountSui, setFundingAmountSui] = useState<string>('0.1');
  const [launching, setLaunching] = useState(false);

  // Voice & AI State
  const [aiState, setAiState] = useState<'idle' | 'listening' | 'thinking' | 'speaking'>('idle');
  const [voiceStatus, setVoiceStatus] = useState('Tap the mic button below to speak');
  const [liveTranscript, setLiveTranscript] = useState('');
  const [ttsEnabled, setTtsEnabled] = useState(true);
  const [audioPermission, setAudioPermission] = useState<
    'checking' | 'granted' | 'prompt' | 'denied'
  >('checking');
  const [requestingAudio, setRequestingAudio] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [latestReceipt, setLatestReceipt] = useState<ExecutionReceipt | null>(null);
  const [copiedReceiptField, setCopiedReceiptField] = useState<string>('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);

  // Scrollable User History Rows & Detail Panel State (Hides 3D Orb While Open)
  const [historyPanelOpen, setHistoryPanelOpen] = useState(false);
  const [historyPanelData, setHistoryPanelData] = useState<HistoryPanelData | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [selectedHistoryDigest, setSelectedHistoryDigest] = useState<string | null>(null);
  const [historyCategoryFilter, setHistoryCategoryFilter] = useState<HistoryFilterTab>('all');
  const [historySearchQuery, setHistorySearchQuery] = useState<string>('');
  const [historyTargetQuery, setHistoryTargetQuery] = useState<string>('');

  const [liveOutputText, setLiveOutputText] = useState<string>('');
  const isLiveActiveRef = useRef(false);

  const aiStateRef = useRef(aiState);
  aiStateRef.current = aiState;
  const userRecordsHydratedRef = useRef(false);
  const lastSyncedUserRecordRef = useRef('');

  useEffect(() => {
    setStudioView(initialView);
  }, [initialView]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const checkViewport = () => setIsMobile(window.innerWidth <= 640);
    checkViewport();
    window.addEventListener('resize', checkViewport);
    return () => window.removeEventListener('resize', checkViewport);
  }, []);

  async function requestAudioPermission(): Promise<boolean> {
    if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setAudioPermission('denied');
      return false;
    }
    setRequestingAudio(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      setAudioPermission('granted');
      if ('speechSynthesis' in window) {
        window.speechSynthesis.getVoices();
      }
      return true;
    } catch {
      if (navigator.permissions?.query) {
        try {
          const status = await navigator.permissions.query({
            name: 'microphone' as PermissionName,
          });
          setAudioPermission(status.state === 'denied' ? 'denied' : 'prompt');
        } catch {
          setAudioPermission('prompt');
        }
      } else {
        setAudioPermission('prompt');
      }
      return false;
    } finally {
      setRequestingAudio(false);
    }
  }

  // Ask for microphone/audio permission once user is authenticated
  useEffect(() => {
    if (typeof window === 'undefined' || !authChecked || !authSession) return;
    let mounted = true;
    let permStatus: PermissionStatus | null = null;

    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'microphone' as PermissionName })
        .then((status) => {
          if (!mounted) return;
          permStatus = status;
          if (status.state === 'granted') {
            setAudioPermission('granted');
          } else if (status.state === 'denied') {
            setAudioPermission('denied');
          } else {
            setAudioPermission('prompt');
          }
          status.onchange = () => {
            if (!mounted) return;
            setAudioPermission(
              status.state === 'granted'
                ? 'granted'
                : status.state === 'denied'
                ? 'denied'
                : 'prompt'
            );
          };
        })
        .catch(() => {});
    }

    // Trigger browser audio authorization dialog on load
    requestAudioPermission();

    return () => {
      mounted = false;
      if (permStatus) permStatus.onchange = null;
    };
  }, [authChecked, authSession]);

  function sanitizeHydratedMessages(rawList: unknown): ChatMessage[] {
    if (!Array.isArray(rawList) || rawList.length === 0) return [];

    const normalizeReceiptClock = (rawTs?: unknown): string | undefined => {
      const s = typeof rawTs === 'string' ? rawTs.trim() : '';
      if (!s) return undefined;
      // Convert "02:55:16 PM" -> "02:55 PM"
      return s.replace(/^(\d{1,2}:\d{2}):\d{2}(\s*[AP]M)$/i, '$1$2');
    };

    const filtered = rawList.filter((item): item is ChatMessage => {
      if (!item || typeof item !== 'object') return false;
      const m = item as ChatMessage;
      if (typeof m.text !== 'string' || !m.text.trim()) return false;
      // Drop pure non-Latin ASR noise bubbles & legacy system error boilerplate
      if (!/[A-Za-z0-9]/.test(m.text)) return false;
      if (
        m.text.includes("Unfortunately, I'm still encountering issues") ||
        m.text.includes('persistent authentication problem') ||
        m.text.includes("It seems I'm unable to process the transaction") ||
        m.text.includes('still experiencing issues with processing') ||
        m.text.includes('Authenticated as ')
      ) {
        return false;
      }
      return true;
    });

    const normalized: ChatMessage[] = filtered.map((m) => {
      const recTime = normalizeReceiptClock(m.receipts?.[0]?.timestamp);
      const txOnlyReceipts = Array.isArray(m.receipts)
        ? m.receipts.filter(
            (r) =>
              Array.isArray(r?.transactions) &&
              r.transactions.some((tx: any) => Boolean(tx?.suiscanUrl || tx?.digest))
          )
        : undefined;
      return {
        ...m,
        timestamp: m.timestamp || recTime,
        receipts: txOnlyReceipts && txOnlyReceipts.length > 0 ? txOnlyReceipts : undefined,
        animateReveal: false,
      };
    });

    // Backfill paired user message timestamp if the immediately following agent reply recovered one
    for (let i = 0; i < normalized.length - 1; i++) {
      const cur = normalized[i]!;
      const next = normalized[i + 1]!;
      if (cur.role === 'user' && !cur.timestamp && next.role === 'agent' && next.timestamp) {
        cur.timestamp = next.timestamp;
      }
    }

    return normalized;
  }

  const sessionStorageHydratedRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !authChecked || !authSession) return;
    if (sessionStorageHydratedRef.current) return;
    const savedVol = sessionStorage.getItem('iwallet_luma_volume');
    if (savedVol) setLumaVolume(Number(savedVol) || 54);
    try {
      sessionStorage.removeItem('iwallet_latest_receipt');
      setLatestReceipt(null);
      if (isValidPasskeyCredential(authSession) && authSession.iwalletIdentityId) {
        const savedMsgs = sessionStorage.getItem('iwallet_messages');
        if (savedMsgs) {
          const parsed = JSON.parse(savedMsgs);
          const cleaned = sanitizeHydratedMessages(parsed);
          if (cleaned.length > 0) {
            setMessages(cleaned);
          }
        }
      } else {
        setMessages([]);
        sessionStorage.removeItem('iwallet_messages');
      }
    } catch {
      // ignore
    } finally {
      sessionStorageHydratedRef.current = true;
    }
    const pending = sessionStorage.getItem('iwallet_pending_prompt');
    if (pending) {
      sessionStorage.removeItem('iwallet_pending_prompt');
      sendVoiceOrChatPrompt(pending);
    }
    const autoVoice = sessionStorage.getItem('iwallet_auto_voice');
    if (autoVoice === '1') {
      sessionStorage.removeItem('iwallet_auto_voice');
      setTimeout(() => void handleVoiceTrigger(), 250);
    }
  }, [authChecked, authSession]);

  useEffect(() => {
    if (typeof window === 'undefined' || !sessionStorageHydratedRef.current) return;
    try {
      const serializable = messages.map(({ animateReveal: _anim, fromLiveTool: _live, ...rest }) => rest);
      sessionStorage.setItem('iwallet_messages', JSON.stringify(serializable));
    } catch {
      // ignore
    }
  }, [messages]);

  // Debounced live Sui Testnet availability check for both initial onboarding and username rename
  useEffect(() => {
    if (!authSession || (authSession.iwalletSuinsName && !editingAgentVoiceModal)) {
      setNameAvailability({ status: 'idle', checkedLabel: '', reason: '' });
      return;
    }
    const raw = agentCallNameInput.trim();
    const label = deriveUnifiedSuiNSLabel(raw);
    const currentLabel = authSession.iwalletSuinsName
      ? deriveUnifiedSuiNSLabel(authSession.iwalletSuinsName)
      : '';
    if (editingAgentVoiceModal && currentLabel && label === currentLabel) {
      setNameAvailability({ status: 'idle', checkedLabel: label, reason: '' });
      return;
    }
    if (!raw || label.length < 3) {
      setNameAvailability(
        raw
          ? {
              status: 'taken',
              checkedLabel: label,
              reason: `Enter at least 3 letters/numbers (e.g. Chinedu -> chinedu.${SUINS_PARENT_DOMAIN}).`,
              verifiedOnChain: false,
            }
          : { status: 'idle', checkedLabel: '', reason: '' }
      );
      return;
    }

    let cancelled = false;
    setNameAvailability({ status: 'checking', checkedLabel: label, reason: '' });
    const timer = setTimeout(() => {
      checkAgentCallNameAvailability({
        checkName: raw,
        address: authSession.passkeyAddress || authSession.iwalletIdentityId || undefined,
        gmail: authSession.gmail,
      })
        .then((res) => {
          if (cancelled) return;
          setNameAvailability({
            status: res.available ? 'available' : 'taken',
            checkedLabel: label,
            reason: res.reason || (res.available ? '' : `"${label}.${SUINS_PARENT_DOMAIN}" is already taken.`),
            verifiedOnChain: Boolean(res.verifiedOnChain),
            suinsExplorerUrl: res.suinsExplorerUrl || null,
          });
        })
        .catch(() => {
          if (!cancelled) {
            setNameAvailability({
              status: 'taken',
              checkedLabel: label,
              reason: 'Unable to verify SuiNS availability on Sui Testnet right now. Please retry.',
              verifiedOnChain: false,
            });
          }
        });
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [agentCallNameInput, authSession, editingAgentVoiceModal]);

  // Preload Passkey rename challenge while modal is open so WebAuthn runs synchronously inside click gesture
  useEffect(() => {
    if (!editingAgentVoiceModal || !authSession?.iwalletIdentityId) {
      setRenamePasskeyChallenge(null);
      return;
    }
    const desiredLabel = deriveUnifiedSuiNSLabel(agentCallNameInput.trim() || authSession.iwalletSuinsName || '');
    const currentLabel = authSession.iwalletSuinsName
      ? deriveUnifiedSuiNSLabel(authSession.iwalletSuinsName)
      : '';
    if (!desiredLabel || desiredLabel.length < 3 || desiredLabel === currentLabel) {
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchAccountPasskeyChallenge('rename_username', desiredLabel)
        .then((ch) => {
          if (!cancelled) {
            setRenamePasskeyChallenge({
              challengeToken: ch.challengeToken,
              challengeMessage: ch.challengeMessage,
            });
          }
        })
        .catch(() => {
          if (!cancelled) setRenamePasskeyChallenge(null);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [editingAgentVoiceModal, agentCallNameInput, authSession?.iwalletIdentityId, authSession?.iwalletSuinsName]);

  // Hydrate saved user record, balance, messages, and latest receipt from the backend store
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!effectiveUserAddress && !effectiveGmail) return;

    let cancelled = false;
    userRecordsHydratedRef.current = false;

    const qs = new URLSearchParams();
    if (effectiveUserAddress) qs.set('address', effectiveUserAddress);
    if (effectiveGmail) qs.set('gmail', effectiveGmail);

    backendFetch(`${getBackendBaseUrl()}/api/user-records?${qs.toString()}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data || !data.ok) return;
        const nextPolicy = data.latestPolicyId && !syncedPolicyId ? String(data.latestPolicyId) : syncedPolicyId;
        if (data.latestPolicyId && !syncedPolicyId) {
          setSyncedPolicyId(nextPolicy);
        }
        let nextCallName = authSession?.agentCallName || '';
        let nextPron = authSession?.agentPronunciation || '';
        if (data.agentCallName) {
          const callName = String(data.agentCallName);
          const pron = String(data.agentPronunciation || data.agentCallName);
          nextCallName = callName;
          nextPron = pron;
          setAgentCallNameInput((prev) => prev || callName);
          setAgentPronunciationInput((prev) => prev || pron);
          setAuthSession((prev) => {
            if (!prev) return prev;
            if (prev.agentCallName === callName && prev.agentPronunciation === pron) return prev;
            const next: GoogleAuthSession = {
              ...prev,
              agentCallName: callName,
              agentPronunciation: pron,
            };
            saveGoogleSession(next);
            return next;
          });
        }
        const hydratedMsgs =
          Array.isArray(data.messages) && data.messages.length > 0
            ? sanitizeHydratedMessages(data.messages)
            : null;
        if (hydratedMsgs && hydratedMsgs.length > 0) {
          setMessages((prev) => {
            const cleanPrev = sanitizeHydratedMessages(prev);
            if (cleanPrev.length === 0) return hydratedMsgs;
            const sig = (m: ChatMessage) =>
              `${String(m.role || '').toLowerCase()}::${String(m.text || '').trim()}`;
            const merged: ChatMessage[] = hydratedMsgs.map((m) => ({ ...m }));
            let searchFrom = 0;
            for (const item of cleanPrev) {
              const target = sig(item);
              let idx = -1;
              for (let i = searchFrom; i < merged.length; i++) {
                if (sig(merged[i]!) === target) {
                  idx = i;
                  break;
                }
              }
              if (idx >= 0) {
                merged[idx] = {
                  ...merged[idx]!,
                  timestamp: merged[idx]!.timestamp || item.timestamp,
                  steps: item.steps?.length ? item.steps : merged[idx]!.steps,
                  receipts: item.receipts?.length ? item.receipts : merged[idx]!.receipts,
                };
                searchFrom = idx + 1;
              } else {
                merged.push(item);
                searchFrom = merged.length;
              }
            }
            return merged;
          });
        }
        setLatestReceipt(null);
        userRecordsHydratedRef.current = true;

        if (effectiveUserAddress && effectiveUserAddress.startsWith('0x')) {
          // Only mark synced if Supabase already had latestReceipt cleared; otherwise allow the sync
          // effect below to flush cleaned timestamps + latestReceipt: null to Supabase once!
          if (!data.latestReceipt) {
            lastSyncedUserRecordRef.current = JSON.stringify({
              userAddress: verifiedPasskeyOwner || effectiveUserAddress,
              gmail: effectiveGmail || '',
              authMode: hasVerifiedPasskey ? 'google-passkey' : '',
              iwalletAgentName: authSession?.iwalletAgentName || '',
              iwalletIdentityId: effectiveUserAddress,
              iwalletSuinsName: authSession?.iwalletSuinsName || '',
              agentCallName: nextCallName,
              agentPronunciation: nextPron,
              activePolicyId: nextPolicy || '',
              maxBudgetSui: maxBudgetSui || '0.5',
              gasStationTxDigest: authSession?.gasStationTxDigest || '',
              messages: hydratedMsgs || messages,
              latestReceipt: null,
            });
          }
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveUserAddress, effectiveGmail]);

  // Persist user record, messages, and latest receipt in the backend store when changed by user actions
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!effectiveUserAddress || !effectiveUserAddress.startsWith('0x')) return;
    if (!userRecordsHydratedRef.current) return;

    const payload = {
      userAddress: verifiedPasskeyOwner || effectiveUserAddress,
      gmail: effectiveGmail || '',
      authMode: hasVerifiedPasskey ? 'google-passkey' : '',
      iwalletAgentName: authSession?.iwalletAgentName || '',
      iwalletIdentityId: effectiveUserAddress,
      iwalletSuinsName: authSession?.iwalletSuinsName || '',
      agentCallName: authSession?.agentCallName || '',
      agentPronunciation: authSession?.agentPronunciation || '',
      activePolicyId: syncedPolicyId || '',
      maxBudgetSui: maxBudgetSui || '0.5',
      gasStationTxDigest: authSession?.gasStationTxDigest || '',
      messages,
      latestReceipt: null,
    };
    const serialized = JSON.stringify(payload);
    if (serialized === lastSyncedUserRecordRef.current) return;

    const timer = setTimeout(() => {
      lastSyncedUserRecordRef.current = serialized;
      backendFetch(`${getBackendBaseUrl()}/api/user-records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: serialized,
      }).catch(() => {});
    }, 350);

    return () => clearTimeout(timer);
  }, [
    effectiveUserAddress,
    verifiedPasskeyOwner,
    effectiveGmail,
    authSession?.iwalletAgentName,
    authSession?.iwalletSuinsName,
    authSession?.agentCallName,
    authSession?.agentPronunciation,
    authSession?.gasStationTxDigest,
    syncedPolicyId,
    maxBudgetSui,
    messages,
    latestReceipt,
  ]);

  // Load persisted Google OAuth + Passkey + IIdentityV2 session from localStorage & verify on-chain
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const onSessionUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      if (detail?.session) {
        setAuthSession(detail.session);
        setAuthChecked(true);
      }
      if (detail?.receipt) {
        setLatestReceipt(detail.receipt);
      }
      if (detail?.portfolio) {
        setAgentPortfolio(detail.portfolio);
      }
    };
    window.addEventListener('iwallet-session-changed', onSessionUpdated);

    const cleanupListeners = () => {
      window.removeEventListener('iwallet-session-changed', onSessionUpdated);
    };

    if (window.location.hash.includes('id_token=')) {
      processGoogleOAuthCallbackHash(window.location.hash)
        .then((res) => {
          setAuthSession(res.session);
          setAuthChecked(true);
          if (res.receipt) setLatestReceipt(res.receipt);
          if (res.portfolio) setAgentPortfolio(res.portfolio);
          window.history.replaceState({}, document.title, window.location.pathname);
        })
        .catch(() => {
          const existing = getStoredGoogleSession();
          if (existing) {
            setAuthSession(existing);
            setAuthChecked(true);
          }
        });
      return cleanupListeners;
    }

    const stored = getStoredGoogleSession();
    if (!stored) {
      router.replace('/');
      return cleanupListeners;
    }

    setAuthSession(stored);
    setAuthChecked(true);
    if (stored.agentCallName) setAgentCallNameInput(stored.agentCallName);
    if (stored.agentPronunciation) setAgentPronunciationInput(stored.agentPronunciation);

    // 1. Direct Sui Testnet GraphQL verification of IIdentityV2 (works even when backend is offline)
    if (stored.iwalletIdentityId) {
      verifyIIdentityOnChain(stored.iwalletIdentityId).then((chainRes) => {
        if (!chainRes) return;
        setWalletSuiBalance(chainRes.formattedSui);
        if (chainRes.onChainVerified) {
          setOnChainIWallet(chainRes);
          setAuthSession((prev) => {
            if (!prev) return prev;
            const keepPasskey = isValidPasskeyCredential(prev);
            const next: GoogleAuthSession = {
              ...prev,
              passkeyAddress: keepPasskey ? prev.passkeyAddress : null,
              passkeyPublicKey: keepPasskey ? prev.passkeyPublicKey : null,
              passkeyCredentialId: keepPasskey ? prev.passkeyCredentialId : null,
              iwalletIdentityId: chainRes.address.toLowerCase(),
              iwalletAgentName: chainRes.agentName || prev.iwalletAgentName || null,
              iwalletObjectType: chainRes.objectType,
              iwalletIdentityHashHex: chainRes.identityHashHex || prev.iwalletIdentityHashHex || null,
              activePolicy: chainRes.activePolicy || prev.activePolicy || null,
              onChainVerified: true,
            };
            saveGoogleSession(next);
            return next;
          });
        } else if (!stored.onChainVerified) {
          setOnChainIWallet(null);
          setLatestReceipt(null);
          sessionStorage.removeItem('iwallet_latest_receipt');
          setAgentCallNameInput('');
          setAgentPronunciationInput('');
          setAuthSession((prev) => {
            if (!prev) return prev;
            const next: GoogleAuthSession = {
              ...prev,
              iwalletAgentName: null,
              iwalletIdentityId: null,
              iwalletObjectType: null,
              iwalletIdentityHashHex: null,
              iwalletSuinsName: null,
              iwalletSuinsNftId: null,
              suinsExplorerUrl: null,
              suinsTxDigest: null,
              activePolicy: null,
              onChainVerified: false,
              agentCallName: null,
              agentPronunciation: null,
              gasStationTxDigest: null,
            };
            saveGoogleSession(next);
            return next;
          });
        }
      });
    }

    // 2. Sync with backend /api/user-account when backend is online (never logs user out automatically)
    backendFetch(`${getBackendBaseUrl()}/api/user-account`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) return;
        if (data.session?.token && data.session?.expiresAt) {
          try {
            storeSession(new URL(getBackendBaseUrl()).origin, data.session);
          } catch {
            // ignore malformed origin
          }
        }
        if (
          data.ok &&
          data.exists &&
          data.onChainVerified &&
          data.account?.iwalletIdentityId &&
          isValidPasskeyCredential(data.account)
        ) {
          const verifiedId = String(data.account.iwalletIdentityId).toLowerCase();
          setAuthSession((prev) => {
            const base = prev || stored;
            const updated: GoogleAuthSession = {
              ...base,
              gmail: data.account.gmail || base.gmail,
              googleName: data.account.name || base.googleName || null,
              googlePicture: data.account.picture || base.googlePicture || null,
              passkeyAddress: data.account.passkeyAddress,
              passkeyPublicKey: data.account.passkeyPublicKey,
              passkeyCredentialId: data.account.passkeyCredentialId,
              iwalletAgentName: data.account.iwalletAgentName || base.iwalletAgentName || null,
              iwalletIdentityId: verifiedId,
              iwalletObjectType: data.account.iwalletObjectType || base.iwalletObjectType || null,
              iwalletIdentityHashHex:
                data.account.iwalletIdentityHashHex || base.iwalletIdentityHashHex || null,
              iwalletSuinsName: data.account.iwalletSuinsName || base.iwalletSuinsName || null,
              iwalletSuinsNftId: data.account.iwalletSuinsNftId || base.iwalletSuinsNftId || null,
              suinsExplorerUrl: data.account.suinsExplorerUrl || base.suinsExplorerUrl || null,
              suinsTxDigest: data.account.suinsTxDigest || base.suinsTxDigest || null,
              custodyMode: data.account.custodyMode || base.custodyMode || null,
              requiresClientZkProof: Boolean(
                data.account.requiresClientZkProof ??
                  base.requiresClientZkProof ??
                  (data.account.custodyMode === 'user-machine')
              ),
              activePolicy: data.account.activePolicy || base.activePolicy || null,
              onChainVerified: true,
              agentCallName: data.account.agentCallName || base.agentCallName || null,
              agentPronunciation:
                data.account.agentPronunciation || base.agentPronunciation || null,
              gasStationTxDigest: data.account.gasStationTxDigest || base.gasStationTxDigest || null,
              authMode: 'google_oauth',
            };
            if (updated.agentCallName) setAgentCallNameInput(updated.agentCallName);
            if (updated.agentPronunciation) setAgentPronunciationInput(updated.agentPronunciation);
            saveGoogleSession(updated);
            return updated;
          });
          verifyIIdentityOnChain(verifiedId).then((chainRes) => {
            if (chainRes?.onChainVerified) {
              setOnChainIWallet(chainRes);
              setWalletSuiBalance(chainRes.formattedSui);
            }
          });
        } else if (data.ok && !data.exists) {
          setOnChainIWallet(null);
          setLatestReceipt(null);
          setMessages([]);
          sessionStorage.removeItem('iwallet_latest_receipt');
          sessionStorage.removeItem('iwallet_messages');
          setAgentCallNameInput('');
          setAgentPronunciationInput('');
          setAuthSession((prev) => {
            const base = prev || stored;
            const keepPasskey = isValidPasskeyCredential(base);
            const needsOnboarding: GoogleAuthSession = {
              ...base,
              passkeyAddress: keepPasskey ? base.passkeyAddress : null,
              passkeyPublicKey: keepPasskey ? base.passkeyPublicKey : null,
              passkeyCredentialId: keepPasskey ? base.passkeyCredentialId : null,
              iwalletAgentName: null,
              iwalletIdentityId: null,
              iwalletObjectType: null,
              iwalletIdentityHashHex: null,
              iwalletSuinsName: null,
              iwalletSuinsNftId: null,
              suinsExplorerUrl: null,
              suinsTxDigest: null,
              activePolicy: null,
              onChainVerified: false,
              agentCallName: null,
              agentPronunciation: null,
              gasStationTxDigest: null,
            };
            saveGoogleSession(needsOnboarding);
            return needsOnboarding;
          });
          setAccountModalOpen(false);
        }
      })
      .catch(() => {
        // Backend unreachable: stay logged in via localStorage & direct Sui GraphQL verification
      });

    return cleanupListeners;
  }, [router]);

  function phoneticSkeletonClient(word: string): string {
    return word
      .toLowerCase()
      .trim()
      .replace(/[-_'.,!?]/g, '')
      .replace(/ph/g, 'f')
      .replace(/gh/g, 'g')
      .replace(/kn/g, 'n')
      .replace(/wr/g, 'r')
      .replace(/wh/g, 'w')
      .replace(/ck/g, 'k')
      .replace(/qu/g, 'kw')
      .replace(/x/g, 'ks')
      .replace(/c/g, 'k')
      .replace(/z/g, 's')
      .replace(/y/g, 'i')
      .replace(/oo/g, 'u')
      .replace(/ee/g, 'i')
      .replace(/ai|ay|ei/g, 'a')
      .replace(/ey/g, 'i')
      .replace(/oh/g, 'o')
      .replace(/ah|uh/g, 'a')
      .replace(/eh/g, 'e')
      .replace(/[^a-z]/g, '')
      .replace(/(.)\1+/g, '$1');
  }

  function normalizeSpokenAgentWakeCall(rawText: string): {
    called: boolean;
    normalizedText: string;
    callName: string;
    pronunciation: string;
  } {
    const cleanText = rawText.trim();
    const callName = (authSession?.agentCallName || agentCallNameInput || '').trim();
    const pronunciation = (
      authSession?.agentPronunciation ||
      agentPronunciationInput ||
      callName
    ).trim();
    if (!cleanText || !callName) {
      return { called: false, normalizedText: cleanText, callName: '', pronunciation: '' };
    }

    const lowerText = cleanText.toLowerCase();
    const lowerCall = callName.toLowerCase();
    const lowerPron = pronunciation.toLowerCase();
    const pronSpaced = lowerPron.replace(/[-_]+/g, ' ').trim();
    const pronJoined = pronSpaced.replace(/\s+/g, '');

    if (lowerText.includes(lowerCall)) {
      return { called: true, normalizedText: cleanText, callName, pronunciation };
    }
    if (pronSpaced && lowerText.includes(pronSpaced)) {
      const re = new RegExp(pronSpaced.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      return {
        called: true,
        normalizedText: cleanText.replace(re, callName),
        callName,
        pronunciation,
      };
    }
    if (pronJoined && lowerText.includes(pronJoined)) {
      const re = new RegExp(pronJoined.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      return {
        called: true,
        normalizedText: cleanText.replace(re, callName),
        callName,
        pronunciation,
      };
    }

    const skelCall = phoneticSkeletonClient(callName);
    const skelPron = phoneticSkeletonClient(pronunciation);
    const words = cleanText.split(/\s+/);
    let matched = false;
    const mapped = words.map((w) => {
      const puncMatch = w.match(/^([^a-zA-Z0-9]*)([a-zA-Z0-9'-]+)([^a-zA-Z0-9]*)$/);
      const core = puncMatch ? puncMatch[2] : w;
      const skel = phoneticSkeletonClient(core);
      if (skel.length >= 2 && (skel === skelCall || skel === skelPron)) {
        matched = true;
        return puncMatch ? `${puncMatch[1]}${callName}${puncMatch[3]}` : callName;
      }
      return w;
    });
    return {
      called: matched,
      normalizedText: matched ? mapped.join(' ') : cleanText,
      callName,
      pronunciation,
    };
  }

  function handlePreviewPronunciation() {
    const callName = agentCallNameInput.trim() || authSession?.agentCallName || 'your agent';
    const pron = (
      agentPronunciationInput.trim() ||
      authSession?.agentPronunciation ||
      callName
    ).replace(/[-_]+/g, ' ');
    speakLadyVoice(`Hi! I am ${pron}. Whenever you call ${pron}, I will understand and respond.`);
  }

  async function handleSpeakToSetPronunciation() {
    if (audioPermission !== 'granted') {
      const granted = await requestAudioPermission();
      if (!granted) {
        setOnboardingError('Please allow microphone access in your browser to record pronunciation.');
        return;
      }
    }
    const SpeechRecognition =
      (window as unknown as { SpeechRecognition?: any; webkitSpeechRecognition?: any })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: any }).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setOnboardingError('Speech recognition is supported in Chrome, Edge, or Brave.');
      return;
    }
    const rec = new SpeechRecognition();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.continuous = false;
    rec.onstart = () => setRecordingPronunciation(true);
    rec.onresult = (ev: any) => {
      const spoken = ev?.results?.[0]?.[0]?.transcript?.trim() || '';
      if (spoken) {
        setAgentPronunciationInput(spoken);
        if (!agentCallNameInput.trim()) {
          setAgentCallNameInput(spoken.split(/\s+/)[0]);
        }
      }
    };
    rec.onerror = () => setRecordingPronunciation(false);
    rec.onend = () => setRecordingPronunciation(false);
    rec.start();
  }

  async function handleProvisionIWallet(e: React.FormEvent) {
    e.preventDefault();
    if (!authSession) return;

    const existingSubdomain = authSession.iwalletSuinsName
      ? deriveUnifiedSuiNSLabel(authSession.iwalletSuinsName)
      : '';
    const isEditingExisting = Boolean(
      isValidPasskeyCredential(authSession) &&
        authSession.iwalletIdentityId &&
        authSession.onChainVerified &&
        existingSubdomain
    );

    const chosenAgentName = (
      agentCallNameInput.trim() ||
      (isEditingExisting ? authSession.agentCallName || existingSubdomain : '')
    ).trim();
    const desired = deriveUnifiedSuiNSLabel(chosenAgentName);
    const isUsernameChanged = Boolean(isEditingExisting && desired && desired !== existingSubdomain);

    if (!chosenAgentName || desired.length < 3) {
      setOnboardingError(
        'Please enter a unique name for your Agent & iWallet (at least 3 letters/numbers, e.g. Chinedu, Kairo, Zuri).'
      );
      return;
    }
    const chosenPronunciation = (agentPronunciationInput.trim() || chosenAgentName).trim();

    setOnboardingBusy(true);
    setOnboardingError(null);
    setOnboardingStep(
      isEditingExisting
        ? isUsernameChanged
          ? `Waiting for Passkey verification to rename ${existingSubdomain}.${SUINS_PARENT_DOMAIN} → ${desired}.${SUINS_PARENT_DOMAIN}...`
          : `Updating pronunciation for ${chosenAgentName} (${desired}.${SUINS_PARENT_DOMAIN})...`
        : isValidPasskeyCredential(authSession)
          ? `Provisioning ${chosenAgentName} (${desired}.${SUINS_PARENT_DOMAIN}) on Sui Testnet...`
          : `Creating Passkey Profile & provisioning ${chosenAgentName} (${desired}.${SUINS_PARENT_DOMAIN})...`
    );
    setAiState('thinking');

    try {
      if (isEditingExisting) {
        if (!isUsernameChanged) {
          setVoiceStatus(`Saving pronunciation for "${chosenAgentName}" (${chosenPronunciation})...`);
          const savedVoice = await saveAgentVoiceIdentity({
            userAddress: authSession.passkeyAddress || authSession.iwalletIdentityId,
            gmail: authSession.gmail,
            agentCallName: chosenAgentName,
            agentPronunciation: chosenPronunciation,
          });
          const nextSess: GoogleAuthSession = {
            ...authSession,
            agentCallName: savedVoice.agentCallName,
            agentPronunciation: savedVoice.agentPronunciation,
          };
          saveGoogleSession(nextSess);
          setAuthSession(nextSess);
          setEditingAgentVoiceModal(false);
          setAiState('idle');
          const spokenPron = savedVoice.agentPronunciation.replace(/[-_]+/g, ' ');
          speakLadyVoice(
            `Got it! I am ${chosenAgentName}, pronounced ${spokenPron}. Call me ${chosenAgentName} anytime or send funds to ${desired} dot ${SUINS_PARENT_DOMAIN}.`
          );
          return;
        }

        if (!authSession.passkeyPublicKey) {
          throw new Error('Passkey public key missing. Recover your Passkey first before renaming.');
        }

        // Preserve iOS Safari / Chrome WebAuthn user-gesture when pre-verified + preloaded
        let ch = renamePasskeyChallenge;
        if (
          !(
            ch &&
            nameAvailability.status === 'available' &&
            nameAvailability.checkedLabel === desired
          )
        ) {
          const avail = await checkAgentCallNameAvailability({
            checkName: chosenAgentName,
            address: authSession.passkeyAddress || authSession.iwalletIdentityId || undefined,
            gmail: authSession.gmail,
          });
          if (!avail.available) {
            throw new Error(avail.reason || `"${desired}.${SUINS_PARENT_DOMAIN}" is not available on Sui Testnet.`);
          }
          if (!ch) {
            ch = await fetchAccountPasskeyChallenge('rename_username', desired);
          }
        }
        const passkeySignature = await signAccountPasskeyChallenge(
          ch.challengeMessage,
          authSession.passkeyPublicKey
        );
        setOnboardingStep(`Swapping ${existingSubdomain}.${SUINS_PARENT_DOMAIN} → ${desired}.${SUINS_PARENT_DOMAIN} on Sui Testnet...`);
        const renamed = await renameAgentUsernameWithPasskey({
          newName: chosenAgentName,
          agentPronunciation: chosenPronunciation,
          challengeToken: ch.challengeToken,
          passkeySignature,
        });
        setAuthSession(renamed.session);
        setRenamePasskeyChallenge(null);
        setEditingAgentVoiceModal(false);
        if (renamed.receipt) {
          setLatestReceipt(renamed.receipt);
        }
        setServerStatus((prev) =>
          prev
            ? {
                ...prev,
                iwalletSuinsName: renamed.iwalletSuinsName,
                iwalletSuinsSubname: renamed.iwalletSuinsName,
                iwalletSuinsNftId: null,
                iwalletSuinsExplorerUrl: renamed.suiscanTxUrl || prev.iwalletSuinsExplorerUrl,
              }
            : null
        );
        void fetchAgentPortfolio(undefined, false);
        setAiState('idle');
        const spokenPron = renamed.agentPronunciation.replace(/[-_]+/g, ' ');
        speakLadyVoice(
          `Renamed! Call me ${renamed.agentCallName}, pronounced ${spokenPron}. Your funds stay safe in your same iWallet and now receive at ${desired} dot ${SUINS_PARENT_DOMAIN}.`
        );
        return;
      }

      const check = await checkAgentCallNameAvailability({
        checkName: chosenAgentName,
        address: authSession.passkeyAddress || authSession.iwalletIdentityId || undefined,
        gmail: authSession.gmail,
      });
      if (!check.available) {
        throw new Error(
          check.reason ||
            `The name "${chosenAgentName}" (${desired}.${SUINS_PARENT_DOMAIN}) is already taken. Please choose another unique name.`
        );
      }

      setVoiceStatus(
        `Creating Passkey owner & deploying ${chosenAgentName} (${desired}.${SUINS_PARENT_DOMAIN})...`
      );
      const res = await provisionAgentIWallet({
        gmail: authSession.gmail,
        googleName: authSession.googleName,
        passkeyAddress: authSession.passkeyAddress,
        passkeyPublicKey: authSession.passkeyPublicKey,
        passkeyCredentialId: authSession.passkeyCredentialId,
        suinsName: desired,
        agentCallName: chosenAgentName,
        agentPronunciation: chosenPronunciation,
        budgetCapSui: Number(maxBudgetSui || 0.5),
      });
      const updatedSession: GoogleAuthSession = {
        ...res.session,
        agentCallName: res.session.agentCallName || chosenAgentName,
        agentPronunciation: res.session.agentPronunciation || chosenPronunciation,
      };
      saveGoogleSession(updatedSession);
      setAuthSession(updatedSession);
      setEditingAgentVoiceModal(false);
      if (res.receipt) {
        setLatestReceipt(res.receipt);
      }
      if (res.result?.iwalletIdentityId) {
        const mintedId = String(res.result.iwalletIdentityId);
        setSyncedPolicyId(mintedId);
        verifyIIdentityOnChain(mintedId).then((chainRes) => {
          if (chainRes?.onChainVerified) {
            setOnChainIWallet(chainRes);
            setWalletSuiBalance(chainRes.formattedSui);
          }
        });
        void fetchAgentPortfolio(undefined, false);
      }
      setAiState('idle');
      const spokenPron = chosenPronunciation.replace(/[-_]+/g, ' ');
      speakLadyVoice(
        `Welcome! I am ${spokenPron}, your personal Sui agent. Your non-custodial iWallet ${desired}.${SUINS_PARENT_DOMAIN} is live on-chain and owned by your Passkey.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setOnboardingError(msg);
      setAiState('idle');
    } finally {
      setOnboardingBusy(false);
      setOnboardingStep(null);
      setVoiceStatus('Tap the mic button below to speak');
    }
  }

  function handleSelectPolicyCoin(nextCoinType: string) {
    const k = normalizeCoinTypeKey(nextCoinType);
    const target =
      selectablePolicyCoins.find((c) => normalizeCoinTypeKey(c.coinType) === k) ||
      selectablePolicyCoins[0];
    if (!target) return;
    const isTargetSui = normalizeCoinTypeKey(target.coinType) === normalizeCoinTypeKey(PROFILE_SUI_COIN_TYPE);
    const cp = isTargetSui ? null : coinPolicyByKey.get(k) || null;
    const hasDed = isTargetSui || Boolean(cp);
    const capVal = isTargetSui
      ? Number(activePolicyInfo?.budgetCapSui ?? 0.5)
      : Number(cp?.budgetCapHuman ?? 0);
    const nextScale = buildCoinCalibrationScale({
      symbol: target.symbol,
      currentCap: capVal,
      hasDedicatedPolicy: hasDed,
      vaultBalance: target.numericBalance,
    });
    setSelectedPolicyCoinType(target.coinType);
    setPreparedPolicyBudget(null);
    setPolicyBudgetError(null);
    setPolicyBudgetSuccess(null);
    setBudgetDraftSui(nextScale.initialDraft);
  }

  async function refreshProfileVaultData() {
    if (!authSession?.iwalletIdentityId && !verifiedIdentityId) return;
    const idTarget = verifiedIdentityId || authSession?.iwalletIdentityId || '';
    setProfileHoldingsLoading(true);
    try {
      const [holdingsRes] = await Promise.all([
        fetchAccountHoldings().catch(() => null),
        fetchAgentPortfolio(undefined, false),
        idTarget ? verifyIIdentityOnChain(idTarget).then((c) => c && c.onChainVerified && setOnChainIWallet(c)) : Promise.resolve(),
      ]);
      if (holdingsRes?.holdings) {
        setProfileHoldings(holdingsRes.holdings);
      }
      if (Array.isArray(holdingsRes?.coinPolicies)) {
        setCoinPolicies(holdingsRes.coinPolicies);
      }
    } finally {
      setProfileHoldingsLoading(false);
    }
  }

  const fetchUserVoicePersona = useCallback(async () => {
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/live-voice/persona`);
      if (!res.ok) return;
      const data = await res.json();
      if (data?.ok && data?.persona) {
        setVoicePersona({
          gender: data.persona.gender === 'masculine' ? 'masculine' : 'feminine',
          voiceName:
            data.persona.voiceName ||
            (data.persona.gender === 'masculine' ? 'Charon' : 'Aoede'),
          diction: data.persona.diction || 'conversational',
          accentLocale: data.persona.accentLocale || 'en-US',
          customPersona: String(data.persona.customPersona || ''),
        });
      }
    } catch {
      // ignore offline
    }
  }, []);

  useEffect(() => {
    if (!authChecked || !authSession) return;
    void fetchUserVoicePersona();
  }, [authChecked, authSession, fetchUserVoicePersona]);

  useEffect(() => {
    if (!accountModalOpen) {
      setPreparedPolicyBudget(null);
      return;
    }
    setPolicyBudgetError(null);
    setPolicyBudgetSuccess(null);
    setVoicePersonaStatus(null);
    const scale = buildCoinCalibrationScale({
      symbol: selectedPolicyCoin?.symbol || 'SUI',
      currentCap: currentPolicyCapSui,
      hasDedicatedPolicy: hasSelectedCoinDedicatedPolicy,
      vaultBalance: selectedCoinVaultBalance,
    });
    setBudgetDraftSui(scale.initialDraft);
    void refreshProfileVaultData();
    void fetchUserVoicePersona();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountModalOpen]);

  // Preload Gas-Station-sponsored set_policy_v2 / set_coin_policy_v3 tx bytes so Passkey signs synchronously on click
  useEffect(() => {
    if (!accountModalOpen || !canSubmitPolicyBudget || !selectedPolicyCoin) {
      setPreparedPolicyBudget(null);
      setPreparingPolicyBudget(false);
      return;
    }
    let cancelled = false;
    setPreparingPolicyBudget(true);
    const targetCoinType = selectedPolicyCoin.coinType;
    const targetSymbol = selectedPolicyCoin.symbol;
    const timer = setTimeout(() => {
      preparePolicyBudgetUpdate({
        budgetCapAmount: budgetDraftSui,
        coinType: targetCoinType,
        symbol: targetSymbol,
      })
        .then((res) => {
          if (!cancelled) {
            setPreparedPolicyBudget({
              coinType: res.coinType,
              symbol: res.symbol,
              budgetCapAmount: res.budgetCapHuman ?? res.budgetCapSui,
              policyTicket: res.policyTicket,
              txBytesBase64: res.txBytesBase64,
            });
          }
        })
        .catch(() => {
          if (!cancelled) setPreparedPolicyBudget(null);
        })
        .finally(() => {
          if (!cancelled) setPreparingPolicyBudget(false);
        });
    }, 280);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    accountModalOpen,
    budgetDraftSui,
    canSubmitPolicyBudget,
    selectedPolicyCoin?.coinType,
    selectedPolicyCoin?.symbol,
  ]);

  async function handleApplyPolicyBudget() {
    if (!authSession || !selectedPolicyCoin) return;
    if (!authSession.passkeyPublicKey) {
      setPolicyBudgetError(
        'Passkey public key missing on this session. Recover your Passkey first before updating your spending budget.'
      );
      return;
    }
    if (!canSubmitPolicyBudget) return;

    setApplyingPolicyBudget(true);
    setPolicyBudgetError(null);
    setPolicyBudgetSuccess(null);
    try {
      const targetCoinType = selectedPolicyCoin.coinType;
      const targetSymbol = selectedPolicyCoin.symbol;
      let prepared =
        preparedPolicyBudget &&
        normalizeCoinTypeKey(preparedPolicyBudget.coinType) === normalizeCoinTypeKey(targetCoinType) &&
        Math.abs(preparedPolicyBudget.budgetCapAmount - budgetDraftSui) < 0.0001
          ? preparedPolicyBudget
          : null;
      if (!prepared) {
        const freshPrep = await preparePolicyBudgetUpdate({
          budgetCapAmount: budgetDraftSui,
          coinType: targetCoinType,
          symbol: targetSymbol,
        });
        prepared = {
          coinType: freshPrep.coinType,
          symbol: freshPrep.symbol,
          budgetCapAmount: freshPrep.budgetCapHuman ?? freshPrep.budgetCapSui,
          policyTicket: freshPrep.policyTicket,
          txBytesBase64: freshPrep.txBytesBase64,
        };
      }

      const passkeySignature = await signSponsoredPasskeyTransaction(
        prepared.txBytesBase64,
        authSession.passkeyPublicKey
      );
      const res = await executePolicyBudgetUpdate({
        policyTicket: prepared.policyTicket,
        txBytesBase64: prepared.txBytesBase64,
        passkeySignature,
      });

      const nextPolicy = res.activePolicy;
      const updatedSym = res.symbol || targetSymbol;
      const updatedCap = Number(res.budgetCapHuman ?? res.budgetCapSui ?? budgetDraftSui);
      setPreparedPolicyBudget(null);
      if (res.isSui !== false) {
        setMaxBudgetSui(String(updatedCap));
      }
      setBudgetDraftSui(updatedCap);
      if (Array.isArray(res.coinPolicies)) {
        setCoinPolicies(res.coinPolicies);
      } else if (res.coinPolicy) {
        setCoinPolicies((prev) => {
          const next = prev.filter(
            (cp) => normalizeCoinTypeKey(cp.coinType) !== normalizeCoinTypeKey(res.coinPolicy!.coinType)
          );
          return [...next, res.coinPolicy!];
        });
      }
      if (res.isSui !== false && nextPolicy) {
        setOnChainIWallet((prev) => (prev ? { ...prev, activePolicy: nextPolicy } : prev));
        setServerStatus((prev) => (prev ? { ...prev, activePolicy: nextPolicy } : prev));
        setAuthSession((prev) => {
          if (!prev) return prev;
          const nextSess: GoogleAuthSession = {
            ...prev,
            activePolicy: nextPolicy,
          };
          saveGoogleSession(nextSess);
          return nextSess;
        });
      }
      if (res.receipt) {
        setLatestReceipt(res.receipt);
      }
      setPolicyBudgetSuccess(
        `✓ ${updatedSym} spending limit updated to ${formatBudgetCoinNum(updatedCap)} ${updatedSym} on-chain.`
      );
      void refreshProfileVaultData();
      speakLadyVoice(
        `Your ${updatedSym} spending budget limit is now ${formatBudgetCoinNum(updatedCap)} ${updatedSym} on-chain.`
      );
    } catch (err) {
      setPolicyBudgetError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplyingPolicyBudget(false);
    }
  }

  async function refreshDeleteVaultHoldings() {
    if (!authSession?.iwalletIdentityId) return;
    setDeleteVaultLoading(true);
    setDeleteAgentError(null);
    try {
      const targetLabel = authSession.iwalletSuinsName
        ? deriveUnifiedSuiNSLabel(authSession.iwalletSuinsName)
        : undefined;
      const [holdingsRes, chRes] = await Promise.all([
        fetchAccountHoldings(),
        fetchAccountPasskeyChallenge('delete_agent', targetLabel),
      ]);
      setDeleteVaultHoldings(holdingsRes.holdings || []);
      setDeletePasskeyChallenge({
        challengeToken: chRes.challengeToken,
        challengeMessage: chRes.challengeMessage,
      });
    } catch (err) {
      setDeleteAgentError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleteVaultLoading(false);
    }
  }

  function openDeleteAgentModal() {
    setDeleteAgentError(null);
    setPreparedSweep(null);
    setResetPasskeyOnDelete(false);
    setDeleteAgentModalOpen(true);
    setAccountModalOpen(false);
    setEditingAgentVoiceModal(false);
    void refreshDeleteVaultHoldings();
  }

  async function handlePrepareAssetSweep() {
    if (!authSession?.iwalletIdentityId) return;
    const dest = sweepDestinationInput.trim();
    if (!dest) {
      setDeleteAgentError('Enter a destination Sui address (0x...) or .sui name first.');
      return;
    }
    setSweepBusy(true);
    setDeleteAgentError(null);
    try {
      const res = await prepareAccountAssetSweep(dest);
      if (res.empty) {
        setPreparedSweep(null);
        await refreshDeleteVaultHoldings();
        return;
      }
      setPreparedSweep({
        empty: false,
        destinationAddress: res.destinationAddress,
        assets: res.assets || [],
        sweepTicket: res.sweepTicket,
        txBytesBase64: res.txBytesBase64,
      });
    } catch (err) {
      setDeleteAgentError(err instanceof Error ? err.message : String(err));
    } finally {
      setSweepBusy(false);
    }
  }

  async function handleExecuteAssetSweep() {
    if (!authSession?.passkeyPublicKey) {
      setDeleteAgentError('No registered Passkey found on this session. Recover your Passkey first.');
      return;
    }
    if (!preparedSweep?.sweepTicket || !preparedSweep?.txBytesBase64) {
      setDeleteAgentError('Prepare the asset transfer transaction first before signing with Passkey.');
      return;
    }
    setSweepBusy(true);
    setDeleteAgentError(null);
    try {
      // Invoke WebAuthn synchronously inside the click gesture before awaiting backend execution
      const passkeySignature = await signSponsoredSweepTransaction(
        preparedSweep.txBytesBase64,
        authSession.passkeyPublicKey
      );
      const res = await executeAccountAssetSweep({
        sweepTicket: preparedSweep.sweepTicket,
        txBytesBase64: preparedSweep.txBytesBase64,
        passkeySignature,
      });
      setPreparedSweep(null);
      if (res.receipt) {
        setLatestReceipt(res.receipt);
      }
      await refreshDeleteVaultHoldings();
      speakLadyVoice(
        'All assets have been moved out of your agent vault to your destination account. You can now safely delete your agent.'
      );
    } catch (err) {
      setDeleteAgentError(err instanceof Error ? err.message : String(err));
    } finally {
      setSweepBusy(false);
    }
  }

  async function handleConfirmDeleteAgent() {
    if (!authSession) return;
    if (!authSession.passkeyPublicKey) {
      setDeleteAgentError('Passkey authentication is required to delete your agent.');
      return;
    }
    if (deleteVaultHoldings.length > 0) {
      setDeleteAgentError(
        'Your iWallet still holds assets. Move all assets to your destination account first before deleting.'
      );
      return;
    }
    if (!deletePasskeyChallenge) {
      setDeleteAgentError('Loading Passkey authorization challenge... Please click again in a moment.');
      void refreshDeleteVaultHoldings();
      return;
    }
    setDeleteAgentBusy(true);
    setDeleteAgentError(null);
    try {
      const passkeySignature = await signAccountPasskeyChallenge(
        deletePasskeyChallenge.challengeMessage,
        authSession.passkeyPublicKey
      );
      const res = await deleteAgentWithPasskey({
        challengeToken: deletePasskeyChallenge.challengeToken,
        passkeySignature,
        resetPasskeyAlso: resetPasskeyOnDelete,
      });
      saveGoogleSession(res.session);
      setAuthSession(res.session);
      setOnChainIWallet(null);
      setAgentPortfolio(null);
      setSyncedPolicyId('');
      setWalletSuiBalance(null);
      setPendingZkIntents([]);
      setIntentProveError(null);
      setServerStatus((prev) =>
        prev
          ? {
              ...prev,
              hasIWallet: false,
              onChainVerified: false,
              iwalletAgentName: null,
              iwalletSuinsName: null,
              iwalletSuinsSubname: null,
              iwalletSuinsNftId: null,
              iwalletSuinsExplorerUrl: null,
              iwalletIdentityId: null,
              iwalletObjectType: null,
              iwalletIdentityHashHex: null,
              activePolicy: null,
            }
          : null
      );
      if (res.receipt) {
        setLatestReceipt(res.receipt);
      }
      setAgentCallNameInput('');
      setAgentPronunciationInput('');
      setPreparedSweep(null);
      setSweepDestinationInput('');
      setDeleteVaultHoldings([]);
      setDeletePasskeyChallenge(null);
      setDeleteAgentModalOpen(false);
      setEditingAgentVoiceModal(false);
      setAccountModalOpen(false);
      speakLadyVoice(
        'Your previous agent has been deleted and its SuiNS username is released. Pick a new name whenever you are ready to create another iWallet.'
      );
    } catch (err) {
      setDeleteAgentError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleteAgentBusy(false);
    }
  }

  async function handleRecoverExistingPasskey() {
    if (!authSession) return;
    setOnboardingBusy(true);
    setOnboardingError(null);
    setOnboardingStep('Prompting WebAuthn to recover your existing device Passkey...');
    try {
      const recovered = await recoverPasskeyUserProfile(authSession.passkeyPublicKey);
      const nextSess: GoogleAuthSession = {
        ...authSession,
        passkeyAddress: recovered.passkeyAddress,
        passkeyPublicKey: recovered.passkeyPublicKey,
        passkeyCredentialId: recovered.passkeyCredentialId,
      };
      saveGoogleSession(nextSess);
      setAuthSession(nextSess);
    } catch (err) {
      setOnboardingError(err instanceof Error ? err.message : String(err));
    } finally {
      setOnboardingBusy(false);
      setOnboardingStep(null);
    }
  }

  function handleLogout() {
    sessionStorageHydratedRef.current = false;
    clearGoogleSession();
    setAuthSession(null);
    setOnChainIWallet(null);
    setAuthChecked(false);
    setAgentPortfolio(null);
    setLatestReceipt(null);
    setMessages([]);
    sessionStorage.removeItem('iwallet_latest_receipt');
    sessionStorage.removeItem('iwallet_messages');
    setPendingZkIntents([]);
    setIntentProveError(null);
    setAccountModalOpen(false);
    setHistoryPanelOpen(false);
    setHistoryPanelData(null);
    setSelectedHistoryDigest(null);
    stopLiveSessionRef.current?.();
    router.replace('/');
  }

  useEffect(() => {
    let cancelled = false;
    const idHash = onChainIWallet?.identityHashHex || authSession?.iwalletIdentityHashHex || null;
    const idObj = verifiedIdentityId || authSession?.iwalletIdentityId || null;
    const ownerAddr = verifiedPasskeyOwner || authSession?.passkeyAddress || null;
    if (!idObj && !ownerAddr) {
      setLocalZkSecretStatus({ checked: false, hasLocalSecret: false, identityHashHex: null });
      return;
    }
    loadLocalZkSecret({
      identityHashHex: idHash,
      identityId: idObj,
      passkeyAddress: ownerAddr,
    })
      .then((rec: LocalZkSecretRecord | null) => {
        if (cancelled) return;
        setLocalZkSecretStatus({
          checked: true,
          hasLocalSecret: Boolean(rec?.zk_secret && rec?.w),
          identityHashHex: rec?.identityHashHex || null,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setLocalZkSecretStatus({ checked: true, hasLocalSecret: false, identityHashHex: null });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    authSession?.iwalletIdentityHashHex,
    authSession?.iwalletIdentityId,
    authSession?.passkeyAddress,
    onChainIWallet?.identityHashHex,
    verifiedIdentityId,
    verifiedPasskeyOwner,
  ]);

  async function handleApproveAndProveIntent(intent: PendingZkIntentClient) {
    setProvingIntentId(intent.intentId);
    setIntentProveError(null);
    try {
      const proof = await provePendingZkIntentOnDevice({
        intent,
        passkeyAddress: verifiedPasskeyOwner || authSession?.passkeyAddress || null,
      });
      const res = await executePendingZkIntent(proof);
      setPendingZkIntents((prev) => prev.filter((item) => item.intentId !== intent.intentId));

      if (res.receipt) {
        setLatestReceipt(res.receipt);
      }
      const amountDisplay = String(intent.amountHuman || '').trim();
      const assetTicker = String(intent.asset || '').trim();
      const formattedAmount =
        assetTicker && !amountDisplay.toUpperCase().endsWith(assetTicker.toUpperCase())
          ? `${amountDisplay} ${assetTicker}`
          : amountDisplay;
      const successMsg = `Authorized & executed ${intent.action} (${formattedAmount}) via on-device Groth16 ZK proof.`;
      setMessages((prev) => [
        ...prev,
        {
          role: 'agent',
          text: successMsg,
          receipts: res.receipt ? [res.receipt] : undefined,
        },
      ]);
      if (effectiveUserAddress) {
        fetchWalletBalance(effectiveUserAddress).catch(() => {});
        fetchAgentPortfolio(undefined, false).catch(() => {});
        fetchMarketFeed(effectiveUserAddress, !onlyMyAddress).catch(() => {});
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setIntentProveError(msg);
    } finally {
      setProvingIntentId(null);
    }
  }

  function enqueuePendingZkIntents(incoming: PendingZkIntentClient[]) {
    if (!Array.isArray(incoming) || incoming.length === 0) return;
    setIntentProveError(null);
    setPendingZkIntents((prev) => {
      const seen = new Set(prev.map((p) => p.intentId));
      const merged = [...prev];
      for (const item of incoming) {
        if (item?.intentId && !seen.has(item.intentId)) {
          seen.add(item.intentId);
          merged.push(item);
        }
      }
      return merged;
    });
  }

  // Zero-click autonomous proving fallback while a vault is still in 'user-machine' custody
  useEffect(() => {
    if (
      !autoProveInBrowser ||
      !localZkSecretStatus.hasLocalSecret ||
      provingIntentId ||
      pendingZkIntents.length === 0
    ) {
      return;
    }
    void handleApproveAndProveIntent(pendingZkIntents[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoProveInBrowser, localZkSecretStatus.hasLocalSecret, pendingZkIntents, provingIntentId]);

  async function handleDelegateSecretToSeal(override?: { zkSecret: string; salt: string }) {
    if (!authSession) return;
    setDelegatingSeal(true);
    setBackupStatusMsg(null);
    try {
      let zkSecret = override?.zkSecret || '';
      let salt = override?.salt || '';
      if (!zkSecret || !salt) {
        const rec = await loadLocalZkSecret({
          identityHashHex:
            onChainIWallet?.identityHashHex || authSession.iwalletIdentityHashHex || null,
          identityId: verifiedIdentityId || authSession.iwalletIdentityId || null,
          passkeyAddress: verifiedPasskeyOwner || authSession.passkeyAddress || null,
        });
        if (!rec?.zk_secret || !rec?.salt) {
          throw new Error(
            'Local Poseidon secret not found on this browser. Import your .iwallet-key.json backup first to enable autonomous MCP Seal mode.'
          );
        }
        zkSecret = rec.zk_secret;
        salt = rec.salt;
      }

      await delegateSecretToSeal({ zkSecret, salt });
      setAuthSession((prev) => {
        if (!prev) return prev;
        const nextSess: GoogleAuthSession = {
          ...prev,
          custodyMode: 'agent-seal',
          requiresClientZkProof: false,
        };
        saveGoogleSession(nextSess);
        return nextSess;
      });
      setServerStatus((prev) =>
        prev ? { ...prev, custodyMode: 'agent-seal', requiresClientZkProof: false } : prev
      );
      setBackupStatusMsg(
        '✓ Autonomous Mysten Seal MCP enabled! AI transfers & trades now execute under the hood within your Passkey guardrails.'
      );
    } catch (err) {
      setBackupStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDelegatingSeal(false);
    }
  }

  async function handleExportZkBackup() {
    setBackupStatusMsg(null);
    try {
      const pass = backupPassphrase.trim();
      if (pass.length < 6) {
        throw new Error('Enter a backup passphrase of at least 6 characters first.');
      }
      const backup = await exportEncryptedKeyBackup({
        passkeyAddress: verifiedPasskeyOwner || authSession?.passkeyAddress || null,
        identityHashHex:
          onChainIWallet?.identityHashHex || authSession?.iwalletIdentityHashHex || null,
        identityId: verifiedIdentityId || authSession?.iwalletIdentityId || null,
        passphrase: pass,
      });
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const label = (authSession?.iwalletSuinsName || 'iwallet').replace(/[^a-z0-9._-]/gi, '_');
      a.href = url;
      a.download = `${label}.iwallet-key.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setBackupStatusMsg('✓ Encrypted .iwallet-key.json backup downloaded.');
    } catch (err) {
      setBackupStatusMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleImportZkBackup(file: File) {
    setBackupStatusMsg(null);
    try {
      const pass = backupPassphrase.trim();
      if (pass.length < 6) {
        throw new Error('Enter your backup passphrase before importing the file.');
      }
      const text = await file.text();
      const parsed = JSON.parse(text) as EncryptedZkBackupFile;
      const rec = await importEncryptedKeyBackup(parsed, pass);
      setLocalZkSecretStatus({
        checked: true,
        hasLocalSecret: Boolean(rec.zk_secret && rec.w),
        identityHashHex: rec.identityHashHex,
      });
      if (rec.zk_secret && rec.salt && authSession?.custodyMode !== 'agent-seal') {
        await handleDelegateSecretToSeal({ zkSecret: rec.zk_secret, salt: rec.salt }).catch(
          () => {}
        );
      }
      setBackupStatusMsg((prevMsg) =>
        prevMsg && prevMsg.includes('Mysten Seal')
          ? prevMsg
          : `✓ Restored Poseidon secret for ${shortAddr(rec.identityHashHex)} & synced Autonomous MCP.`
      );
    } catch (err) {
      setBackupStatusMsg(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRotateToDeviceCustodialVault() {
    if (!authSession) return;
    if (
      !window.confirm(
        `Provision a fresh IIdentityV2 vault whose Poseidon secret lives strictly on this device and rebind your .${SUINS_PARENT_DOMAIN} name?`
      )
    ) {
      return;
    }
    setRotatingVault(true);
    setBackupStatusMsg(null);
    try {
      const currentSub = (
        authSession.iwalletSuinsName ||
        authSession.iwalletAgentName ||
        'agent'
      )
        .trim()
        .toLowerCase();
      const res = await provisionAgentIWallet({
        gmail: authSession.gmail,
        googleName: authSession.googleName,
        passkeyAddress: authSession.passkeyAddress,
        passkeyPublicKey: authSession.passkeyPublicKey,
        passkeyCredentialId: authSession.passkeyCredentialId,
        suinsName: currentSub,
        agentCallName: authSession.agentCallName || undefined,
        agentPronunciation: authSession.agentPronunciation || undefined,
        forceNew: true,
      });
      setAuthSession(res.session);
      setLocalZkSecretStatus({
        checked: true,
        hasLocalSecret: true,
        identityHashHex: res.session.iwalletIdentityHashHex || null,
      });
      if (res.receipt) setLatestReceipt(res.receipt);
      if (res.session.iwalletIdentityId) {
        verifyIIdentityOnChain(res.session.iwalletIdentityId).then((v) => {
          if (v) setOnChainIWallet(v);
        });
      }
      setBackupStatusMsg(
        '✓ Rotated to a fresh device-custodial IIdentityV2 vault (Poseidon secret on this device only).'
      );
    } catch (err) {
      setBackupStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRotatingVault(false);
    }
  }

  useEffect(() => {
    setAgentPortfolio(null);
    setActiveDrawer('none');
    if (!effectiveUserAddress) return;
    const qs = new URLSearchParams();
    if (effectiveUserAddress) qs.set('address', effectiveUserAddress);
    if (effectiveGmail) qs.set('gmail', effectiveGmail);
    const addrQuery = qs.toString() ? `?${qs.toString()}` : '';
    backendFetch(`${getBackendBaseUrl()}/api/status${addrQuery}`)
      .then((r) => r.json())
      .then((data: ServerStatus) => {
        setServerStatus(data);
        setSyncedPolicyId(data.policyObjectId || '');
      })
      .catch(() => {});
  }, [effectiveUserAddress, effectiveGmail]);

  const fetchWalletBalance = async (address: string) => {
    setLoadingBalance(true);
    try {
      const chainRes = await verifyIIdentityOnChain(address);
      if (chainRes) {
        setWalletSuiBalance(chainRes.formattedSui);
        if (chainRes.onChainVerified) {
          setOnChainIWallet(chainRes);
        }
        return;
      }
      const fallback = await backendFetch(
        `${getBackendBaseUrl()}/api/wallet-balance?address=${encodeURIComponent(address)}`
      );
      if (fallback.ok) {
        const data = await fallback.json();
        if (data.formattedSui !== undefined) {
          setWalletSuiBalance(data.formattedSui);
        }
      }
    } catch {
      // ignore network error
    } finally {
      setLoadingBalance(false);
    }
  };

  const fetchMarketFeed = async (overrideAddress?: string, showAllOverride?: boolean) => {
    try {
      const addr = overrideAddress !== undefined ? overrideAddress : effectiveUserAddress || undefined;
      const showAll = showAllOverride !== undefined ? showAllOverride : !onlyMyAddress;
      if (!addr && !showAll) {
        setTokens([]);
        setSelectedTokenSymbol('');
        return;
      }
      const qs = new URLSearchParams();
      if (addr) qs.set('address', addr);
      if (showAll) qs.set('all', 'true');
      const queryStr = qs.toString() ? `?${qs.toString()}` : '';
      const res = await backendFetch(`${getBackendBaseUrl()}/api/tokens${queryStr}`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.tokens)) {
        setTokens(data.tokens);
        setSelectedTokenSymbol((prev) => {
          if (prev && data.tokens.some((t: EnrichedToken) => t.token_symbol === prev)) {
            return prev;
          }
          return data.tokens[0]?.token_symbol || '';
        });
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    setTokens([]);
    setSelectedTokenSymbol('');
    setOnlyMyAddress(true);
    if (!effectiveUserAddress) return;
    fetchMarketFeed(effectiveUserAddress || undefined, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveUserAddress]);

  useEffect(() => {
    if (!effectiveUserAddress || activeDrawer !== 'market') return;
    fetchMarketFeed(effectiveUserAddress || undefined, !onlyMyAddress);
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchMarketFeed(effectiveUserAddress || undefined, !onlyMyAddress);
    }, 6000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveUserAddress, onlyMyAddress, activeDrawer]);

  function speakLadyVoice(text: string, forceBrowserTts = false) {
    // When a continuous Gemini Live audio stream is active, native 24kHz audio handles voice output
    if (isLiveActiveRef.current && !forceBrowserTts) {
      return;
    }
    if (!ttsEnabled || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setAiState('idle');
      return;
    }
    window.speechSynthesis.cancel();
    // Strip URLs, 0x... hex addresses, Move type strings, and base58 digests so TTS never calls out long hashes
    const clean = text
      .replace(/https?:\/\/\S+/gi, 'on Suiscan')
      .replace(/\b(?:your\s+)?(?:iwallet|vault|deposit)\s+address\s+is\s*:?\s*0x[a-fA-F0-9]{8,}\.?/gi, '')
      .replace(/0x[a-fA-F0-9]{8,}(?:::\w+::\w+)?/g, '')
      .replace(/\b[1-9A-HJ-NP-Za-km-z]{42,45}\b/g, '')
      .replace(/\b(?:[A-Z]-){2,}[A-Z]\b/g, (match) => match.split('-').join(', '))
      .replace(/[*_`#[\]()]/g, '')
      .replace(/:\s*\./g, '.')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (!clean) {
      setAiState('idle');
      return;
    }
    let spokenText = clean;
    const savedCallName = (authSession?.agentCallName || agentCallNameInput || '').trim();
    const savedPron = (authSession?.agentPronunciation || agentPronunciationInput || '').trim();
    if (savedCallName && savedPron) {
      const escapedCall = savedCallName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const spokenPron = savedPron.replace(/[-_]+/g, ' ');
      spokenText = spokenText.replace(new RegExp(`\\b${escapedCall}\\b`, 'gi'), spokenPron);
    }
    const utter = new SpeechSynthesisUtterance(spokenText);
    const voices = window.speechSynthesis.getVoices();
    const isMasculineVoice = voicePersona.gender === 'masculine';
    const preferredKeywords = isMasculineVoice
      ? [
          'Google UK English Male',
          'Daniel',
          'Alex',
          'Guy',
          'David',
          'Matthew',
          'Arthur',
          'Male',
          'male',
        ]
      : [
          'Google UK English Female',
          'Google US English',
          'Samantha',
          'Victoria',
          'Zira',
          'Aria',
          'Jenny',
          'Sonia',
          'Female',
          'female',
        ];
    for (const kw of preferredKeywords) {
      const match = voices.find((v) => v.name.includes(kw) && v.lang.startsWith('en'));
      if (match) {
        utter.voice = match;
        break;
      }
    }
    utter.rate = isMasculineVoice ? 1.0 : 1.02;
    utter.pitch = isMasculineVoice ? 0.94 : 1.05;
    utter.volume = Math.max(0, Math.min(1, lumaVolume / 100));
    utter.onstart = () => setAiState('speaking');
    utter.onend = () => setAiState('idle');
    utter.onerror = () => setAiState('idle');
    window.speechSynthesis.speak(utter);
  }

  function nowTimeLabel() {
    return new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  async function handleCreateAndSyncPolicy() {
    if (!currentAccount || !authSession) {
      startGoogleOAuthRedirect().catch((err) =>
        alert(err instanceof Error ? err.message : String(err))
      );
      return;
    }

    const requested = Number(maxBudgetSui || 0.5);
    const scale = buildCoinCalibrationScale({
      symbol: 'SUI',
      currentCap: Number(activePolicyInfo?.budgetCapSui ?? 0.5),
      hasDedicatedPolicy: true,
      vaultBalance: vaultSuiNum,
    });
    setSelectedPolicyCoinType(PROFILE_SUI_COIN_TYPE);
    setBudgetDraftSui(
      clampBudgetIncrease(Number.isFinite(requested) ? requested : scale.floorSui, scale.floorSui, scale.maxSui)
    );
    setActiveDrawer('none');
    setAccountModalOpen(true);
  }

  async function handleLaunchFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!effectiveUserAddress) {
      startGoogleOAuthRedirect().catch((err) =>
        alert(err instanceof Error ? err.message : String(err))
      );
      return;
    }

    setLaunching(true);
    setActiveDrawer('none');
    setAiState('thinking');
    setVoiceStatus(
      `Agent executing [txn1, txn2]: ZK Groth16 -> Check iWallet Balance -> Pull ${fundingAmountSui} SUI -> Launch $${tokenSymbol}...`
    );
    setMessages((prev) => [
      ...prev,
      {
        role: 'user',
        text: `Launch $${tokenSymbol} (${tokenName})`,
        timestamp: formatTurnClockTime(),
      },
    ]);

    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/launch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tokenSymbol,
          tokenName,
          tokenDesc,
          logoUrl,
          fundingAmountSui: Number(fundingAmountSui || 0.1),
          policyObjectId: syncedPolicyId || agentPortfolio?.identityId || undefined,
          userAddress: effectiveUserAddress || undefined,
        }),
      });
      const data = await res.json();
      if (data.error) {
        setMessages((prev) => [
          ...prev,
          {
            role: 'agent',
            text: `Error: ${data.error}`,
            timestamp: formatTurnClockTime(),
            animateReveal: true,
          },
        ]);
        setAiState('idle');
      } else {
        const recs: ExecutionReceipt[] = Array.isArray(data.receipts) ? data.receipts : [];
        if (recs.length > 0) {
          setLatestReceipt(recs[recs.length - 1]);
        }
        if (Array.isArray(data.pendingZkIntents) && data.pendingZkIntents.length > 0) {
          enqueuePendingZkIntents(data.pendingZkIntents);
        }
        setMessages((prev) => [
          ...prev,
          {
            role: 'agent',
            text: data.reply,
            timestamp: formatTurnClockTime(),
            steps: data.steps || [],
            receipts: recs,
            animateReveal: true,
          },
        ]);
        await fetchMarketFeed();
        await fetchAgentPortfolio();
        if (effectiveUserAddress) {
          fetchWalletBalance(effectiveUserAddress);
        }
        setSelectedTokenSymbol(tokenSymbol.toUpperCase());
        if (!isLiveActiveRef.current) {
          setAiState('idle');
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setMessages((prev) => [
        ...prev,
        { role: 'agent', text: `Error: ${msg}`, timestamp: formatTurnClockTime() },
      ]);
      setAiState('idle');
    } finally {
      setLaunching(false);
      setVoiceStatus('Tap the mic button below to speak');
    }
  }

  async function handleDirectCurveTrade(
    action: 'BUY' | 'SELL' | 'CLOSE' | 'GRADUATE',
    token: EnrichedToken
  ) {
    setTradingAction(action);
    try {
      const prompt =
        action === 'BUY'
          ? `Buy $${token.token_symbol} from the bonding curve with ${Number(tradeAmountSui || 0.05)} SUI`
          : action === 'SELL'
          ? `Sell my $${token.token_symbol} tokens back to the bonding curve`
          : action === 'GRADUATE'
          ? `Graduate $${token.token_symbol} tunnel to the Cetus vault`
          : `Close the $${token.token_symbol} bonding curve tunnel`;
      await sendVoiceOrChatPrompt(prompt);
    } finally {
      setTradingAction(null);
    }
  }

  async function handleAgentCurveTrade(
    action: 'BUY' | 'SELL' | 'CLOSE' | 'GRADUATE',
    token: EnrichedToken
  ) {
    if (!authSession) {
      startGoogleOAuthRedirect().catch((err) =>
        alert(err instanceof Error ? err.message : String(err))
      );
      return;
    }
    return handleDirectCurveTrade(action, token);
  }

  async function loadHistorySilent(targetOverride?: string) {
    if (!authSession) {
      startGoogleOAuthRedirect().catch((err) =>
        alert(err instanceof Error ? err.message : String(err))
      );
      return;
    }
    const cleanTarget = (targetOverride ?? '').trim();
    setHistoryPanelOpen(true);
    setHistoryLoading(true);
    setHistoryError(null);
    setHistoryTargetQuery(cleanTarget);
    setSelectedHistoryDigest(null);
    setHistoryCategoryFilter('all');
    setHistorySearchQuery('');
    if (latestReceipt?.title?.startsWith('On-Chain iWallet History')) {
      setLatestReceipt(null);
    }
    try {
      const panel = await fetchAccountHistory({
        target: cleanTarget || undefined,
      });
      setHistoryPanelData(panel);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : 'Unable to load history rows');
    } finally {
      setHistoryLoading(false);
    }
  }

  async function loadMoreHistorySilent() {
    if (!historyPanelData?.hasMoreOnChain || !historyPanelData.nextCursor || historyLoadingMore) {
      return;
    }
    setHistoryLoadingMore(true);
    setHistoryError(null);
    try {
      const more = await fetchAccountHistory({
        target: historyTargetQuery || undefined,
        objCursor: historyPanelData.nextCursor.objCursor,
        addrCursor: historyPanelData.nextCursor.addrCursor,
        rowOffset: historyPanelData.transactions.length,
      });
      setHistoryPanelData((prev) => {
        if (!prev) return more;
        const existingDigests = new Set(prev.transactions.map((r) => r.digest));
        const appended = more.transactions.filter((r) => !existingDigests.has(r.digest));
        const merged = [...prev.transactions, ...appended].map((r, idx) => ({
          ...r,
          rowNumber: idx + 1,
        }));
        return {
          ...prev,
          transactions: merged,
          returnedCount: merged.length,
          totalFetched: prev.totalFetched + appended.length,
          hasMoreOnChain: more.hasMoreOnChain,
          nextCursor: more.nextCursor,
        };
      });
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : 'Unable to load older history rows');
    } finally {
      setHistoryLoadingMore(false);
    }
  }

  function handleCloseHistoryPanel() {
    setHistoryPanelOpen(false);
    setSelectedHistoryDigest(null);
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (aiStateRef.current === 'speaking') {
      setAiState('idle');
    }
  }

  function handleToggleHistoryHeader() {
    if (historyPanelOpen) {
      handleCloseHistoryPanel();
      return;
    }
    void loadHistorySilent('');
  }

  async function sendVoiceOrChatPrompt(text: string) {
    if (!text.trim()) return;
    if (!effectiveUserAddress) {
      startGoogleOAuthRedirect().catch((err) =>
        alert(err instanceof Error ? err.message : String(err))
      );
      return;
    }

    const wakeMatch = normalizeSpokenAgentWakeCall(text);
    const effectiveText = wakeMatch.normalizedText || text.trim();

    const activePendingConfirm = pendingConfirmation;
    const recentHistory = messages
      .filter(
        (m) =>
          typeof m.text === 'string' &&
          m.text.trim().length > 0 &&
          !(m.role === 'agent' && /^Error:\s*(?:Network|Failed\s+to\s+fetch|MCP\s+error)/i.test(m.text.trim()))
      )
      .slice(-36)
      .map((m) => ({
        role: m.role === 'agent' ? ('assistant' as const) : ('user' as const),
        content: m.text.trim(),
      }));

    setLiveTranscript('');
    setMessages((prev) => [
      ...prev,
      { role: 'user', text: effectiveText, timestamp: formatTurnClockTime() },
    ]);
    setAiState('thinking');
    setVoiceStatus(
      wakeMatch.called
        ? `✨ Calling ${wakeMatch.callName} (${wakeMatch.pronunciation}) -> ZK Groth16 -> iWallet...`
        : 'Agent evaluating txn -> ZK Groth16 -> Checking iWallet balance...'
    );

    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: effectiveText,
          history: recentHistory,
          pendingConfirmation: activePendingConfirm || undefined,
          policyObjectId: syncedPolicyId || undefined,
          userAddress: effectiveUserAddress || undefined,
        }),
      });
      const data = await res.json();
      if (data.error) {
        setMessages((prev) => [
          ...prev,
          {
            role: 'agent',
            text: `Error: ${data.error}`,
            timestamp: formatTurnClockTime(),
            animateReveal: true,
          },
        ]);
        if (!isLiveActiveRef.current) {
          setAiState('idle');
        }
      } else {
        if (data.policyId) setSyncedPolicyId(data.policyId);
        const recs: ExecutionReceipt[] = Array.isArray(data.receipts)
          ? data.receipts.filter(
              (r: ExecutionReceipt) =>
                Array.isArray(r?.transactions) &&
                r.transactions.some((tx) => Boolean(tx?.suiscanUrl || tx?.digest))
            )
          : [];

        if (Array.isArray(data.pendingZkIntents) && data.pendingZkIntents.length > 0) {
          enqueuePendingZkIntents(data.pendingZkIntents);
          setPendingConfirmation(null);
        } else if (data.pendingConfirmation && data.pendingConfirmation.domain) {
          setPendingConfirmation(data.pendingConfirmation);
        } else {
          setPendingConfirmation(null);
        }
        setMessages((prev) => [
          ...prev,
          {
            role: 'agent',
            text: data.reply,
            timestamp: formatTurnClockTime(),
            steps: data.steps || [],
            receipts: recs.length > 0 ? recs : undefined,
            animateReveal: true,
          },
        ]);
        fetchMarketFeed();
        fetchAgentPortfolio();
        if (data.updatedVoicePersona) {
          setVoicePersona({
            gender: data.updatedVoicePersona.gender === 'masculine' ? 'masculine' : 'feminine',
            voiceName:
              data.updatedVoicePersona.voiceName ||
              (data.updatedVoicePersona.gender === 'masculine' ? 'Charon' : 'Aoede'),
            diction: data.updatedVoicePersona.diction || 'conversational',
            accentLocale: data.updatedVoicePersona.accentLocale || 'en-US',
            customPersona: String(data.updatedVoicePersona.customPersona || ''),
          });
          void reconnectPersonaRef.current?.(
            "[Confirm warmly in one short sentence that you have switched to the user's requested voice timbre and diction!]"
          );
        } else if (!isLiveActiveRef.current) {
          setAiState('idle');
        }

        if (data.pendingDeposit && effectiveUserAddress) {
          await executeAmbientDepositToIWallet(
            String(data.pendingDeposit.asset || 'SUI'),
            String(data.pendingDeposit.amount || '0.1')
          );
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setMessages((prev) => [
        ...prev,
        { role: 'agent', text: `Error: ${msg}`, timestamp: formatTurnClockTime() },
      ]);
      if (!isLiveActiveRef.current) {
        setAiState('idle');
      }
    } finally {
      setVoiceStatus('Tap the mic button below to speak');
    }
  }

  async function fetchAgentPortfolio(overrideAgentName?: string, announceAssessment?: boolean) {
    try {
      const qs = new URLSearchParams();
      if (overrideAgentName) {
        qs.set('agentName', overrideAgentName);
      } else if (effectiveUserAddress) {
        qs.set('address', effectiveUserAddress);
      }
      const queryStr = qs.toString() ? `?${qs.toString()}` : '';
      const res = await backendFetch(`${getBackendBaseUrl()}/api/agent-portfolio${queryStr}`, {
        cache: 'no-store',
      });
      const data = await res.json();
      if (data.ok) {
        setAgentPortfolio(data);
        if (data.sui?.balanceSui !== undefined) {
          setServerStatus((prev) =>
            prev
              ? {
                  ...prev,
                  agentSuiBalance: data.sui.balanceSui,
                  agentFormattedSui: data.sui.balanceSui.toLocaleString('en-US', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 4,
                  }),
                }
              : prev
          );
        }
      }
    } catch {
      // ignore
    }
  }

  async function handleSelectBotAccount(botName: string) {
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/select-iwallet-agent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentName: botName, userAddress: effectiveUserAddress || undefined }),
      });
      const data = await res.json();
      if (data.ok && data.portfolio) {
        setAgentPortfolio(data.portfolio);
      } else {
        await fetchAgentPortfolio(botName);
      }
    } catch {
      // ignore
    }
  }

  async function handleProvisionNewBot(e: React.FormEvent) {
    e.preventDefault();
    setProvisioningBot(true);
    try {
      const desired = newBotNameInput.trim();
      setNewBotNameInput('');
      await sendVoiceOrChatPrompt(
        desired
          ? `Create my Agent iWallet named ${desired} with a ${Number(maxBudgetSui || 0.5)} SUI spending cap`
          : `Create my Agent iWallet with a ${Number(maxBudgetSui || 0.5)} SUI spending cap`
      );
    } finally {
      setProvisioningBot(false);
    }
  }

  async function handleAgentSendAsset(e: React.FormEvent) {
    e.preventDefault();
    const targetRecipient = transferRecipient.trim() || effectiveUserAddress || '';
    if (!targetRecipient) {
      alert(`Enter a recipient 0x... Sui address / .${SUINS_PARENT_DOMAIN} SuiNS name.`);
      return;
    }

    setSendingAsset(true);
    try {
      setActiveDrawer('none');
      await sendVoiceOrChatPrompt(
        `Send ${transferAmount} ${transferAsset} to ${targetRecipient}`
      );
    } finally {
      setSendingAsset(false);
    }
  }

  async function executeAmbientDepositToIWallet(targetAsset: string, targetAmount: string) {
    setDepositingAsset(true);
    try {
      await fetchAgentPortfolio();
      const targetName =
        agentPortfolio?.suinsName ||
        serverStatus?.iwalletSuinsName ||
        agentPortfolio?.identityId ||
        serverStatus?.iwalletIdentityId ||
        `your Agent .${SUINS_PARENT_DOMAIN} subdomain`;
      const infoMsg = `Send ${targetAmount} ${targetAsset} directly to ${targetName} (${agentPortfolio?.identityId || serverStatus?.iwalletIdentityId || ''}) from any Sui wallet on or off the platform, then ask me to stage received coins.`;
      setMessages((prev) => [...prev, { role: 'agent', text: infoMsg }]);
    } finally {
      setDepositingAsset(false);
    }
  }

  async function handleStageReceivedCoins() {
    setStagingReceived(true);
    try {
      await sendVoiceOrChatPrompt('Stage all received coins into my Agent iWallet');
    } finally {
      setStagingReceived(false);
    }
  }

  async function startVoiceRecognition() {
    if (audioPermission !== 'granted') {
      const granted = await requestAudioPermission();
      if (!granted) {
        setVoiceStatus('Please authorize microphone access in your browser to use audio.');
        return;
      }
    }

    const SpeechRecognition =
      (window as unknown as { SpeechRecognition?: any; webkitSpeechRecognition?: any })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: any }).webkitSpeechRecognition;

    if (!SpeechRecognition) {
      alert('Use Chrome, Brave, or Edge for voice input.');
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = 'en-US';
    recognition.interimResults = true;
    recognition.continuous = false;

    recognition.onstart = () => {
      setAiState('listening');
      const callLabel = authSession?.agentCallName
        ? `Listening for "${authSession.agentCallName}" (${authSession.agentPronunciation || authSession.agentCallName})...`
        : 'Listening...';
      setVoiceStatus(callLabel);
      setLiveTranscript('');
    };

    recognition.onresult = (event: any) => {
      let interim = '';
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const t = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalText += t;
        else interim += t;
      }
      const rawDisplay = finalText || interim;
      const wakePreview = normalizeSpokenAgentWakeCall(rawDisplay);
      setLiveTranscript(wakePreview.normalizedText || rawDisplay);
      if (finalText) {
        sendVoiceOrChatPrompt(wakePreview.normalizedText || finalText.trim());
      }
    };

    recognition.onerror = (event: any) => {
      if (event?.error === 'not-allowed' || event?.error === 'service-not-allowed') {
        setAudioPermission('denied');
        setVoiceStatus('Microphone access denied. Please authorize audio in browser permissions.');
      }
      setAiState('idle');
    };
    recognition.onend = () => {
      if (aiStateRef.current === 'listening') setAiState('idle');
    };

    window.speechSynthesis?.cancel();
    recognition.start();
  }

  const activeHistoryContextForLive = React.useMemo(
    () =>
      historyPanelOpen && historyPanelData
        ? buildActiveHistoryContext(historyPanelData, selectedHistoryDigest)
        : null,
    [historyPanelOpen, historyPanelData, selectedHistoryDigest]
  );

  const handsFreeReady = Boolean(
    authChecked &&
      authSession &&
      hasVerifiedPasskey &&
      authSession.iwalletIdentityId &&
      authSession.iwalletSuinsName &&
      authSession.agentCallName &&
      !accountModalOpen &&
      !editingAgentVoiceModal &&
      !deleteAgentModalOpen
  );

  const wakeSubdomainLabel = React.useMemo(() => {
    const suins = authSession?.iwalletSuinsName || '';
    if (suins) {
      return suins.split('.')[0]?.trim() || '';
    }
    return authSession?.agentCallName || '';
  }, [authSession?.agentCallName, authSession?.iwalletSuinsName]);

  const wakeIdentityMemo = React.useMemo(
    () => ({
      suinsName: authSession?.iwalletSuinsName || null,
      agentCallName: authSession?.agentCallName || null,
      agentPronunciation: authSession?.agentPronunciation || null,
    }),
    [
      authSession?.agentCallName,
      authSession?.agentPronunciation,
      authSession?.iwalletSuinsName,
    ]
  );

  const {
    liveAvailable,
    isLiveActive,
    isStandbyWake,
    isConnecting: isLiveConnecting,
    isMuted: isLiveMuted,
    micLevel,
    interactionLevel,
    liveError,
    startLiveSession,
    stopLiveSession,
    reconnectWithUpdatedPersona,
    toggleMute: toggleLiveMute,
  } = useGeminiLiveVoice({
    volumePct: lumaVolume,
    ttsEnabled,
    handsFreeEnabled: handsFreeReady,
    idleTimeoutMs: 120_000,
    wakeIdentity: wakeIdentityMemo,
    activeHistoryContext: null,
    pendingConfirmation,
    onAiStateChange: setAiState,
    onStatusText: setVoiceStatus,
    onInputTranscript: (txt, isFinal) => {
      if (isFinal && txt.trim()) {
        setLiveTranscript('');
        setMessages((prev) => [
          ...prev,
          { role: 'user', text: txt.trim(), timestamp: formatTurnClockTime() },
        ]);
      } else {
        setLiveTranscript(txt);
      }
    },
    onOutputTranscript: (txt, isFinal) => {
      setLiveOutputText(txt);
      if (isFinal && txt.trim()) {
        const finalAgentText = txt.trim();
        const ts = formatTurnClockTime();
        setMessages((prev) => {
          const lastIdx = prev.length - 1;
          const last = prev[lastIdx];
          // Replace in-place if the previous message was the pre-populated tool reply (`fromLiveTool`)
          // or an immediate consecutive agent chunk from the same turn so agent bubbles never duplicate
          if (last && last.role === 'agent' && (last.fromLiveTool || last.timestamp === ts)) {
            const updated = [...prev];
            updated[lastIdx] = {
              ...last,
              text: finalAgentText,
              timestamp: last.timestamp || ts,
              fromLiveTool: false,
              animateReveal: false,
            };
            return updated;
          }
          return [
            ...prev,
            { role: 'agent', text: finalAgentText, timestamp: ts, animateReveal: false },
          ];
        });
        setLiveOutputText('');
      }
    },
    onTurnArtifacts: (payload) => {
      if (payload.policyId) setSyncedPolicyId(payload.policyId);
      const recs: ExecutionReceipt[] = Array.isArray(payload.receipts)
        ? payload.receipts.filter(
            (r: ExecutionReceipt) =>
              Array.isArray(r?.transactions) &&
              r.transactions.some((tx) => Boolean(tx?.suiscanUrl || tx?.digest))
          )
        : [];

      if (Array.isArray(payload.pendingZkIntents) && payload.pendingZkIntents.length > 0) {
        enqueuePendingZkIntents(payload.pendingZkIntents);
        setPendingConfirmation(null);
      } else if (payload.pendingConfirmation && payload.pendingConfirmation.domain) {
        setPendingConfirmation(payload.pendingConfirmation);
      } else {
        setPendingConfirmation(null);
      }

      if (recs.length > 0 || (payload.steps && payload.steps.length > 0)) {
        setMessages((prev) => [
          ...prev,
          {
            role: 'agent',
            text: payload.reply,
            timestamp: formatTurnClockTime(),
            steps: payload.steps || [],
            receipts: recs.length > 0 ? recs : undefined,
            animateReveal: true,
            fromLiveTool: true,
          },
        ]);
      }

      fetchMarketFeed();
      fetchAgentPortfolio();

      if (payload.updatedVoicePersona) {
        setVoicePersona({
          gender: payload.updatedVoicePersona.gender === 'masculine' ? 'masculine' : 'feminine',
          voiceName:
            payload.updatedVoicePersona.voiceName ||
            (payload.updatedVoicePersona.gender === 'masculine' ? 'Charon' : 'Aoede'),
          diction: payload.updatedVoicePersona.diction || 'conversational',
          accentLocale: payload.updatedVoicePersona.accentLocale || 'en-US',
          customPersona: String(payload.updatedVoicePersona.customPersona || ''),
        });
        setTimeout(() => {
          void reconnectPersonaRef.current?.(
            "[Confirm warmly in one short sentence that you are now speaking in the user's newly selected voice and diction!]"
          );
        }, 450);
      }

      if (payload.pendingDeposit && effectiveUserAddress) {
        void executeAmbientDepositToIWallet(
          String(payload.pendingDeposit.asset || 'SUI'),
          String(payload.pendingDeposit.amount || '0.1')
        );
      }
    },
    onHistoryNav: () => {},
  });

  isLiveActiveRef.current = isLiveActive;
  reconnectPersonaRef.current = reconnectWithUpdatedPersona;
  const stopLiveSessionRef = useRef<(() => void) | null>(null);
  stopLiveSessionRef.current = () => stopLiveSession({ enterStandby: true });

  async function handleSaveVoicePersona(previewLiveAfterSave = true) {
    setSavingVoicePersona(true);
    setVoicePersonaStatus(null);
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/live-voice/persona`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(voicePersona),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setVoicePersonaStatus(
          data?.error || 'Could not save voice & diction profile. Make sure you are signed in.'
        );
        return;
      }
      if (data.persona) {
        setVoicePersona({
          gender: data.persona.gender === 'masculine' ? 'masculine' : 'feminine',
          voiceName: data.persona.voiceName || voicePersona.voiceName,
          diction: data.persona.diction || voicePersona.diction,
          accentLocale: data.persona.accentLocale || voicePersona.accentLocale,
          customPersona: String(data.persona.customPersona || ''),
        });
      }
      const savedName = data?.persona?.voiceName || voicePersona.voiceName;
      setVoicePersonaStatus(`✓ Saved ${savedName} (${voicePersona.gender}) & diction`);
      if (previewLiveAfterSave) {
        setAccountModalOpen(false);
        void reconnectWithUpdatedPersona(
          "[You have just switched to the user's newly saved voice timbre and diction profile. Greet them warmly in one short sentence so they hear your new voice and diction right away.]"
        );
      }
    } catch {
      setVoicePersonaStatus('Network error while saving voice & diction profile.');
    } finally {
      setSavingVoicePersona(false);
    }
  }

  // Voice strictly connects to conversational Gemini Live (or pauses into hands-free Standby)
  async function handleVoiceTrigger() {
    if (isLiveActive) {
      stopLiveSession({ enterStandby: true });
      return;
    }
    if (isLiveConnecting) {
      return;
    }
    if (audioPermission !== 'granted') {
      const granted = await requestAudioPermission();
      if (!granted) {
        setVoiceStatus('Please authorize microphone access in your browser to use Gemini Live.');
        return;
      }
    }
    await startLiveSession();
  }

  const sendPromptRef = useRef(sendVoiceOrChatPrompt);
  sendPromptRef.current = sendVoiceOrChatPrompt;
  const startVoiceRef = useRef(handleVoiceTrigger);
  startVoiceRef.current = handleVoiceTrigger;
  const requestAudioRef = useRef(requestAudioPermission);
  requestAudioRef.current = requestAudioPermission;

  const stableSendPrompt = useCallback((text: string) => {
    sendPromptRef.current(text);
  }, []);
  const stableStartVoice = useCallback(() => {
    void startVoiceRef.current();
  }, []);
  const stableRequestAudio = useCallback(() => requestAudioRef.current(), []);
  const handleOpenMarketDrawer = useCallback(() => setActiveDrawer('market'), []);

  const latestAgentMessage =
    liveOutputText || [...messages].reverse().find((m) => m.role === 'agent')?.text || '';

  const filteredTokens = tokens.filter((t) => {
    if (!onlyMyAddress) return true;
    if (!effectiveUserAddress) return false;
    return t.creator_address?.toLowerCase() === effectiveUserAddress.toLowerCase();
  });

  const activeToken =
    filteredTokens.find((t) => t.token_symbol === selectedTokenSymbol) ||
    filteredTokens[0] ||
    null;

  function renderBondingCurveSvg(tok: EnrichedToken) {
    const W = 400;
    const H = 155;
    const padX = 28;
    const padY = 20;

    // Constant product curve visualization: Price P(x) = x^2 / k as SUI reserve x grows from 0.05 to 500 SUI
    // We use a smooth normalized power curve so both early (0.1 - 5 SUI) and late (up to 500 SUI) stages look crisp
    const curSui = Math.max(0.05, tok.reserveSui || 0.1);
    const maxAxisSui = Math.max(2.0, Math.min(500, curSui * 4));
    const numPts = 48;
    const pts: Array<{ x: number; y: number; sui: number }> = [];

    for (let i = 0; i <= numPts; i++) {
      const ratio = i / numPts;
      const suiVal = ratio * maxAxisSui;
      // In x * y = k, spot price P(x) is proportional to x^2
      const normY = Math.pow(ratio, 1.65);
      const sx = padX + ratio * (W - padX * 2);
      const sy = H - padY - normY * (H - padY * 2);
      pts.push({ x: sx, y: sy, sui: suiVal });
    }

    const pathD = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    const areaD = `${pathD} L ${pts[pts.length - 1].x.toFixed(1)} ${(H - padY).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(H - padY).toFixed(1)} Z`;

    const curRatio = Math.min(1, curSui / maxAxisSui);
    const curX = padX + curRatio * (W - padX * 2);
    const curY = H - padY - Math.pow(curRatio, 1.65) * (H - padY * 2);

    return (
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', overflow: 'visible' }}>
        <defs>
          <linearGradient id="curveGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.38" />
            <stop offset="60%" stopColor="#a855f7" stopOpacity="0.12" />
            <stop offset="100%" stopColor="#05060a" stopOpacity="0.0" />
          </linearGradient>
          <linearGradient id="lineGrad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#60a5fa" />
            <stop offset="50%" stopColor="#c084fc" />
            <stop offset="100%" stopColor="#34d399" />
          </linearGradient>
        </defs>

        {/* Grid lines */}
        {[0.25, 0.5, 0.75].map((g, idx) => (
          <line
            key={idx}
            x1={padX}
            y1={padY + g * (H - padY * 2)}
            x2={W - padX}
            y2={padY + g * (H - padY * 2)}
            stroke="rgba(255,255,255,0.06)"
            strokeDasharray="3 3"
          />
        ))}

        {/* Shaded area under curve */}
        <path d={areaD} fill="url(#curveGrad)" />

        {/* Bonding curve line */}
        <path d={pathD} fill="none" stroke="url(#lineGrad)" strokeWidth="2.5" strokeLinecap="round" />

        {/* Vertical crosshair at current reserve */}
        <line
          x1={curX}
          y1={curY}
          x2={curX}
          y2={H - padY}
          stroke="rgba(52, 211, 153, 0.45)"
          strokeDasharray="2 2"
        />

        {/* Current live reserve marker */}
        <circle cx={curX} cy={curY} r="7" fill="rgba(52, 211, 153, 0.25)" />
        <circle cx={curX} cy={curY} r="4" fill="#34d399" stroke="#05060a" strokeWidth="1.5" />

        <text
          x={Math.min(W - 65, Math.max(padX, curX - 28))}
          y={Math.max(14, curY - 10)}
          fill="#6ee7b7"
          fontSize="10"
          fontWeight="600"
        >
          {curSui.toFixed(3)} SUI
        </text>

        {/* Axis labels */}
        <text x={padX} y={H - 4} fill="#64748b" fontSize="9">
          0 SUI (Seed)
        </text>
        <text x={W - padX} y={H - 4} fill="#94a3b8" fontSize="9" textAnchor="end">
          Target: 500 SUI → Cetus DEX
        </text>
      </svg>
    );
  }

  function renderTradeHistorySvg(tok: EnrichedToken) {
    const W = 400;
    const H = 155;
    const padX = 28;
    const padY = 22;

    const history = tok.trades && tok.trades.length > 0
      ? tok.trades
      : [
          {
            id: 0,
            side: 'SEED' as const,
            sui_amount_mist: tok.reserveSuiMist,
            reserve_sui_mist: tok.reserveSuiMist,
            reserve_token_raw: '1000000000000000',
            price_sui: tok.spotPriceSui,
            tx_digest: null,
            trader: 'agent',
            created_at: '',
          },
        ];

    const values = history.map((h) => Number(h.reserve_sui_mist) / 1_000_000_000);
    const minV = Math.min(...values, 0);
    const maxV = Math.max(...values, minV + 0.1);

    const pts = history.map((h, i) => {
      const x =
        history.length === 1
          ? W / 2
          : padX + (i / (history.length - 1)) * (W - padX * 2);
      const val = Number(h.reserve_sui_mist) / 1_000_000_000;
      const norm = (val - minV) / (maxV - minV || 1);
      const y = H - padY - norm * (H - padY * 2);
      return { x, y, val, side: h.side };
    });

    const lineD =
      pts.length === 1
        ? `M ${padX} ${pts[0].y} L ${W - padX} ${pts[0].y}`
        : pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');

    return (
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ display: 'block' }}>
        {[0.25, 0.5, 0.75].map((g, idx) => (
          <line
            key={idx}
            x1={padX}
            y1={padY + g * (H - padY * 2)}
            x2={W - padX}
            y2={padY + g * (H - padY * 2)}
            stroke="rgba(255,255,255,0.06)"
            strokeDasharray="3 3"
          />
        ))}
        <path d={lineD} fill="none" stroke="#60a5fa" strokeWidth="2.2" strokeLinecap="round" />
        {pts.map((p, i) => (
          <g key={i}>
            <circle
              cx={p.x}
              cy={p.y}
              r="4"
              fill={p.side === 'SELL' ? '#f43f5e' : p.side === 'BUY' ? '#34d399' : '#60a5fa'}
              stroke="#05060a"
              strokeWidth="1.5"
            />
          </g>
        ))}
        <text x={padX} y={H - 4} fill="#64748b" fontSize="9">
          {history.length} tunnel state events
        </text>
        <text x={W - padX} y={H - 4} fill="#93c5fd" fontSize="9" textAnchor="end">
          Latest TVL: {tok.reserveSui.toFixed(3)} SUI
        </text>
      </svg>
    );
  }

  const activeAgentLabel =
    onChainIWallet?.agentName ||
    agentPortfolio?.agentName ||
    serverStatus?.iwalletAgentName ||
    authSession?.iwalletAgentName ||
    (currentAccount ? 'On-Chain iWallet' : 'Provision iWallet');
  const activeAgentSui =
    agentPortfolio?.sui?.balanceSui !== undefined
      ? `${agentPortfolio.sui.balanceSui.toFixed(2)} SUI`
      : onChainIWallet?.formattedSui
      ? `${onChainIWallet.formattedSui} SUI`
      : walletSuiBalance !== null
      ? `${walletSuiBalance} SUI`
      : serverStatus?.agentFormattedSui
      ? `${serverStatus.agentFormattedSui} SUI`
      : '0.00 SUI';

  const allProfileBalances = React.useMemo(() => {
    const byKey = new Map<
      string,
      {
        symbol: string;
        name: string;
        coinType: string;
        formattedBalance: string;
        stagedRaw: string;
        receivingRaw: string;
      }
    >();

    const suiKey = normalizeCoinTypeKey(agentPortfolio?.sui?.coinType || '0x2::sui::SUI');
    byKey.set(suiKey, {
      symbol: 'SUI',
      name: 'Sui Native',
      coinType: agentPortfolio?.sui?.coinType || '0x2::sui::SUI',
      formattedBalance:
        agentPortfolio?.sui?.formattedBalance ||
        (agentPortfolio?.sui?.balanceSui !== undefined
          ? `${agentPortfolio.sui.balanceSui.toFixed(4)} SUI`
          : activeAgentSui),
      stagedRaw: agentPortfolio?.sui?.stagedMist || onChainIWallet?.stagedMist || '0',
      receivingRaw: agentPortfolio?.sui?.receivingMist || onChainIWallet?.receivingMist || '0',
    });

    const usdcCoinType =
      agentPortfolio?.usdc?.coinType ||
      '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC';
    byKey.set(normalizeCoinTypeKey(usdcCoinType), {
      symbol: 'USDC',
      name: 'USD Coin',
      coinType: usdcCoinType,
      formattedBalance: agentPortfolio?.usdc?.formattedBalance || '0.00 USDC',
      stagedRaw: agentPortfolio?.usdc?.stagedRaw || '0',
      receivingRaw: agentPortfolio?.usdc?.receivingRaw || '0',
    });

    for (const tok of agentPortfolio?.tokens || []) {
      const k = normalizeCoinTypeKey(tok.coinType);
      if (!k) continue;
      byKey.set(k, {
        symbol: tok.symbol,
        name: tok.name || tok.symbol,
        coinType: tok.coinType,
        formattedBalance: tok.balanceFormatted,
        stagedRaw: tok.stagedRaw || '0',
        receivingRaw: tok.receivingRaw || '0',
      });
    }

    for (const h of profileHoldings) {
      const k = normalizeCoinTypeKey(h.coinType);
      if (!k) continue;
      byKey.set(k, {
        symbol: h.symbol,
        name: h.name || h.symbol,
        coinType: h.coinType,
        formattedBalance: h.formattedBalance,
        stagedRaw: h.stagedRaw || '0',
        receivingRaw: h.receivingRaw || '0',
      });
    }

    return Array.from(byKey.values());
  }, [activeAgentSui, agentPortfolio, onChainIWallet, profileHoldings]);

  const renderPendingZkIntentsBanner = (compact = false) => {
    if (pendingZkIntents.length === 0) return null;
    return (
      <div
        style={{
          width: '100%',
          maxWidth: compact ? '100%' : 560,
          marginTop: 8,
          background:
            'linear-gradient(180deg, rgba(24, 15, 4, 0.94) 0%, rgba(12, 6, 2, 0.98) 100%)',
          border: '1px solid rgba(52, 211, 153, 0.5)',
          borderRadius: 18,
          padding: compact ? '12px 13px' : '14px 16px',
          textAlign: 'left',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          boxShadow: '0 18px 45px rgba(0, 0, 0, 0.65)',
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
          <span
            style={{
              fontSize: 10.5,
              fontWeight: 700,
              letterSpacing: '0.05em',
              padding: '3px 9px',
              borderRadius: 999,
              background: 'rgba(16, 185, 129, 0.16)',
              border: '1px solid rgba(52, 211, 153, 0.45)',
              color: '#6ee7b7',
            }}
          >
            🔐 ON-DEVICE ZK PROOF REQUIRED ({pendingZkIntents.length})
          </span>
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11,
              color: 'rgba(255, 247, 237, 0.78)',
              cursor: 'pointer',
            }}
            title="When enabled, future requests during this session auto-prove locally in browser WASM without extra clicks."
          >
            <input
              type="checkbox"
              checked={autoProveInBrowser}
              onChange={(e) => setAutoProveInBrowser(e.target.checked)}
            />
            Auto-Prove in Browser
          </label>
        </div>

        {intentProveError && (
          <div
            style={{
              fontSize: 11.5,
              color: '#fda4af',
              background: 'rgba(244, 63, 94, 0.12)',
              border: '1px solid rgba(244, 63, 94, 0.35)',
              borderRadius: 10,
              padding: '7px 10px',
            }}
          >
            {intentProveError}
          </div>
        )}

        {!localZkSecretStatus.hasLocalSecret && authSession?.custodyMode !== 'agent-seal' && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              background: 'rgba(16, 185, 129, 0.08)',
              border: '1px solid rgba(52, 211, 153, 0.28)',
              borderRadius: 10,
              padding: '7px 10px',
              fontSize: 11,
              color: '#a7f3d0',
            }}
          >
            <span>
              Enable <strong>Mysten Seal Autonomous MCP</strong> in Profile (by importing{' '}
              <code>.iwallet-key.json</code>) for zero-click transfers everywhere.
            </span>
            <button
              type="button"
              onClick={() => setAccountModalOpen(true)}
              style={{
                background: 'rgba(16, 185, 129, 0.2)',
                border: '1px solid rgba(52, 211, 153, 0.45)',
                color: '#6ee7b7',
                borderRadius: 8,
                padding: '4px 9px',
                fontSize: 10.5,
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              Open Profile
            </button>
          </div>
        )}

        {pendingZkIntents.map((intent) => {
          const isProving = provingIntentId === intent.intentId;
          return (
            <div
              key={intent.intentId}
              style={{
                background: 'rgba(255, 255, 255, 0.03)',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                borderRadius: 12,
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <span style={{ fontSize: 12.5, fontWeight: 700, color: '#fff7ed' }}>
                  {intent.action.replace(/_/g, ' ').toUpperCase()}:{' '}
                  {intent.asset &&
                  String(intent.amountHuman || '')
                    .trim()
                    .toUpperCase()
                    .endsWith(String(intent.asset).trim().toUpperCase())
                    ? intent.amountHuman
                    : `${intent.amountHuman} ${intent.asset}`}
                </span>
                <span style={{ fontSize: 10, fontFamily: 'monospace', color: '#94a3b8' }}>
                  Agent: {intent.agentName}
                </span>
              </div>
              <div style={{ fontSize: 11, color: 'rgba(255, 247, 237, 0.72)', fontFamily: 'monospace' }}>
                Recipient:{' '}
                {intent.suinsRecipient
                  ? (() => {
                      const lbl = intent.suinsRecipient.split('.')[0] || '';
                      const spelled = lbl.toUpperCase().split('').join('-');
                      return `@${lbl} • ${spelled} • ${intent.suinsRecipient} (${shortAddr(intent.recipient)})`;
                    })()
                  : shortAddr(intent.recipient) || intent.recipient}
              </div>
              <div style={{ fontSize: 10, color: '#94a3b8', fontFamily: 'monospace' }}>
                Commitment: {shortAddr(intent.identityHashHex)} • Intent Hash:{' '}
                {shortAddr(intent.intentHashHex)}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  disabled={Boolean(provingIntentId)}
                  onClick={() => handleApproveAndProveIntent(intent)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 7,
                    padding: '6px 14px',
                    borderRadius: 999,
                    background: isProving
                      ? 'rgba(255, 247, 237, 0.14)'
                      : 'rgba(255, 247, 237, 0.09)',
                    border: '1px solid rgba(255, 247, 237, 0.22)',
                    backdropFilter: 'blur(14px)',
                    WebkitBackdropFilter: 'blur(14px)',
                    color: '#fed7aa',
                    fontSize: 12,
                    fontWeight: 500,
                    cursor: provingIntentId ? 'wait' : 'pointer',
                  }}
                >
                  <span style={{ color: '#34d399', fontWeight: 700 }}>✓</span>
                  <span>
                    {isProving
                      ? 'Generating Groth16 Proof…'
                      : 'Confirm & Generate ZK Proof'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={Boolean(provingIntentId)}
                  onClick={() =>
                    setPendingZkIntents((prev) =>
                      prev.filter((item) => item.intentId !== intent.intentId)
                    )
                  }
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 13px',
                    borderRadius: 999,
                    background: 'rgba(255, 247, 237, 0.04)',
                    border: '1px solid rgba(255, 247, 237, 0.14)',
                    backdropFilter: 'blur(14px)',
                    WebkitBackdropFilter: 'blur(14px)',
                    color: 'rgba(255, 247, 237, 0.72)',
                    fontSize: 12,
                    fontWeight: 500,
                    cursor: 'pointer',
                  }}
                >
                  <span>✕ Reject</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  if (!authChecked || !authSession) {
    return (
      <div
        style={{
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#080503',
        }}
      >
        <style>{`
          @keyframes iwalletSpinOuter {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(360deg); }
          }
        `}</style>
        <div
          style={{
            width: 44,
            height: 44,
            borderRadius: '50%',
            border: '2.5px solid rgba(255, 148, 41, 0.18)',
            borderTopColor: '#ff9429',
            animation: 'iwalletSpinOuter 0.9s linear infinite',
          }}
        />
      </div>
    );
  }

  const isChatEnvironmentActive = Boolean(
    studioView === 'chat' ||
      messages.length > 0 ||
      liveTranscript.trim() ||
      liveOutputText.trim() ||
      aiState !== 'idle' ||
      isLiveActive ||
      isStandbyWake ||
      isLiveConnecting ||
      pendingConfirmation ||
      pendingZkIntents.length > 0
  );

  return (
    <div
      style={{
        minHeight: '100dvh',
        height: '100dvh',
        backgroundColor: '#090200',
        backgroundImage:
          studioView === 'chat'
            ? 'radial-gradient(circle at 50% 0%, rgba(255, 115, 0, 0.36) 0%, rgba(16, 5, 1, 0.96) 38%, #070200 100%)'
            : studioView === 'voice'
            ? 'radial-gradient(circle at 50% 24%, #ff7b00 0%, #d44600 32%, #290901 66%, #080200 96%)'
            : 'linear-gradient(180deg, #f36800 0%, #b83700 34%, #250801 66%, #0a0300 100%)',
        boxShadow:
          studioView === 'chat'
            ? 'inset 0 0 85px rgba(255, 102, 0, 0.65), inset 0 20px 60px rgba(255, 136, 0, 0.35)'
            : 'inset 0 0 55px rgba(255, 110, 0, 0.25)',
        color: '#fff7ed',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        position: 'relative',
        overflow: 'hidden',
        transition: 'background-image 0.4s ease, box-shadow 0.4s ease',
      }}
    >
      {/* Frosted Etched-Glass, Diffused Warm Silhouette & Analog Film-Grain Backdrop */}
      <FrostedGrainBackdrop active={isChatEnvironmentActive} />

      {/* ULTRA-MINIMALISTIC TOP HEADER */}
      <header
        className="luma-header"
        style={{
          width: '100%',
          maxWidth: 1180,
          margin: '0 auto',
          padding: '22px 32px',
          boxSizing: 'border-box',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          zIndex: 25,
          gap: 12,
        }}
      >
        {/* Left: Minimal Brand Button */}
        <div
          onClick={() => navigateView('hub')}
          style={{
            width: 38,
            height: 38,
            borderRadius: '50%',
            background: 'rgba(18, 7, 2, 0.38)',
            border: '1px solid rgba(255, 255, 255, 0.2)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            backdropFilter: 'blur(8px)',
          }}
          title="iWallet Studio"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ color: '#fff7ed' }}
          >
            <path d="M12 2L2 7l10 5 10-5-10-5z" />
            <path d="M2 17l10 5 10-5" />
            <path d="M2 12l10 5 10-5" />
          </svg>
        </div>

        {/* Right: Clean Identity Pill (No Docs & No Unrequested Balance when authenticated) */}
        <div
          className="luma-header-actions"
          style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'flex-end' }}
        >
          {!authSession && (
            <Link
              href="/doc"
              className="luma-docs-pill"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                background: 'rgba(15, 23, 42, 0.5)',
                border: '1px solid rgba(255, 255, 255, 0.16)',
                color: 'rgba(255, 247, 237, 0.86)',
                padding: '8px 13px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 500,
                textDecoration: 'none',
                backdropFilter: 'blur(8px)',
              }}
              title="iWallet User Guide & Documentation"
            >
              Docs
            </Link>
          )}
          <button
            type="button"
            onClick={() => {
              if (authSession) {
                setAccountModalOpen(true);
              } else {
                startGoogleOAuthRedirect().catch((err) =>
                  alert(err instanceof Error ? err.message : String(err))
                );
              }
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              background: authSession
                ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.18) 0%, rgba(15, 23, 42, 0.82) 100%)'
                : 'linear-gradient(135deg, #ff9429 0%, #e04f00 100%)',
              border: authSession
                ? '1px solid rgba(52, 211, 153, 0.42)'
                : '1px solid rgba(255, 214, 165, 0.55)',
              color: '#fff7ed',
              padding: authSession ? '6px 14px 6px 8px' : '8px 14px',
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              backdropFilter: 'blur(8px)',
              boxShadow: authSession
                ? '0 8px 24px rgba(16, 185, 129, 0.18)'
                : '0 8px 24px rgba(255, 122, 0, 0.35)',
            }}
            title={
              authSession
                ? `Signed in via Google as ${authSession.gmail}`
                : 'Sign in with Google'
            }
          >
            {authSession?.googlePicture ? (
              <img
                src={authSession.googlePicture}
                alt=""
                referrerPolicy="no-referrer"
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: '50%',
                  objectFit: 'cover',
                  border: '1px solid rgba(255, 255, 255, 0.26)',
                  flexShrink: 0,
                }}
              />
            ) : (
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: authSession ? '#34d399' : '#fff7ed',
                  boxShadow: authSession ? '0 0 8px #34d399' : 'none',
                  flexShrink: 0,
                }}
              />
            )}
            {authSession ? (
              <span style={{ whiteSpace: 'nowrap' }}>
                {authSession.iwalletSuinsName || authSession.googleName || authSession.gmail}
              </span>
            ) : (
              <span>Sign in with Google</span>
            )}
          </button>
        </div>
      </header>

      {/* =========================================================
          SINGLE ULTRA-MINIMALISTIC VIEW
          Spatial Corner-Orb Conversation Stage + Single Minimal Pill Input
         ========================================================= */}
      <main
        className="luma-main"
        style={{
          position: 'relative',
          zIndex: 12,
          flex: 1,
          width: '100%',
          maxWidth: 980,
          margin: '0 auto',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          padding: isMobile ? '6px 14px 20px' : '8px 28px 28px',
          boxSizing: 'border-box',
          minHeight: 0,
        }}
      >
        <div
          className="luma-center-scroll"
          style={{
            flex: 1,
            width: '100%',
            minHeight: 0,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            padding: 0,
            boxSizing: 'border-box',
          }}
        >
          <SpatialConversationStage
            aiState={aiState}
            isMobile={isMobile}
            agentDisplayName={
              authSession.agentCallName ||
              (authSession.iwalletSuinsName
                ? authSession.iwalletSuinsName.split('.')[0] || 'iWallet AI'
                : 'iWallet AI')
            }
            wakeSubdomainLabel={wakeSubdomainLabel}
            messages={messages}
            liveTranscript={liveTranscript}
            liveOutputText={liveOutputText}
            voiceStatus={voiceStatus}
            liveError={liveError}
            liveAvailable={liveAvailable}
            isLiveActive={isLiveActive}
            isStandbyWake={isStandbyWake}
            isLiveConnecting={isLiveConnecting}
            isLiveMuted={isLiveMuted}
            micLevel={micLevel}
            hasOverlayCards={Boolean(pendingConfirmation || pendingZkIntents.length > 0)}
            renderTurnReceipts={(recs: ExecutionReceipt[]) => {
              const txLinks = recs.flatMap((rec) =>
                (rec.transactions || [])
                  .filter((tx) => Boolean(tx?.suiscanUrl))
                  .map((tx) => ({
                    label: tx.label || 'View on Suiscan',
                    url: tx.suiscanUrl,
                    isCurve: rec.type === 'LAUNCH' || rec.type === 'BUY' || rec.type === 'SELL',
                  }))
              );
              if (txLinks.length === 0) return null;
              const hasCurve = txLinks.some((t) => t.isCurve);
              return (
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 8,
                    marginTop: 2,
                  }}
                >
                  {txLinks.map((tx, idx) => (
                    <a
                      key={`${tx.url}-${idx}`}
                      href={tx.url}
                      target="_blank"
                      rel="noreferrer"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '4px 11px',
                        borderRadius: 999,
                        background: 'rgba(255, 247, 237, 0.08)',
                        border: '1px solid rgba(255, 247, 237, 0.18)',
                        backdropFilter: 'blur(12px)',
                        WebkitBackdropFilter: 'blur(12px)',
                        color: '#fed7aa',
                        fontSize: 11.5,
                        fontWeight: 500,
                        textDecoration: 'none',
                        letterSpacing: '0.01em',
                      }}
                    >
                      <span style={{ color: '#34d399', fontWeight: 700 }}>✓</span>
                      <span>{txLinks.length > 1 ? tx.label : 'View on Suiscan'} ↗</span>
                    </a>
                  ))}
                  {hasCurve && (
                    <button
                      type="button"
                      onClick={handleOpenMarketDrawer}
                      style={{
                        background: 'rgba(255, 247, 237, 0.07)',
                        border: '1px solid rgba(255, 247, 237, 0.16)',
                        color: '#fff7ed',
                        padding: '4px 11px',
                        borderRadius: 999,
                        fontSize: 11.5,
                        fontWeight: 500,
                        cursor: 'pointer',
                      }}
                    >
                      ◈ Curve
                    </button>
                  )}
                </div>
              );
            }}
              renderActiveOverlayCards={() => (
                <>
                  {/* Sleek Frosted Pill Recipient Confirmation Actions (matches View on Suiscan ↗) */}
                  {pendingConfirmation && (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: 8,
                        marginTop: 2,
                      }}
                    >
                      <button
                        type="button"
                        disabled={aiState === 'thinking'}
                        onClick={() =>
                          void sendVoiceOrChatPrompt(
                            `Yes, send ${pendingConfirmation.amount ? `${pendingConfirmation.amount} ` : ''}${pendingConfirmation.asset} to ${pendingConfirmation.domain}`
                          )
                        }
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 7,
                          padding: '6px 14px',
                          borderRadius: 999,
                          background: 'rgba(255, 247, 237, 0.09)',
                          border: '1px solid rgba(255, 247, 237, 0.22)',
                          backdropFilter: 'blur(14px)',
                          WebkitBackdropFilter: 'blur(14px)',
                          color: '#fed7aa',
                          fontSize: 12,
                          fontWeight: 500,
                          letterSpacing: '0.01em',
                          cursor: aiState === 'thinking' ? 'wait' : 'pointer',
                        }}
                      >
                        <span style={{ color: '#34d399', fontWeight: 700 }}>✓</span>
                        <span>
                          Confirm {pendingConfirmation.handle} ({pendingConfirmation.domain})
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={aiState === 'thinking'}
                        onClick={() => setPendingConfirmation(null)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '6px 13px',
                          borderRadius: 999,
                          background: 'rgba(255, 247, 237, 0.04)',
                          border: '1px solid rgba(255, 247, 237, 0.14)',
                          backdropFilter: 'blur(14px)',
                          WebkitBackdropFilter: 'blur(14px)',
                          color: 'rgba(255, 247, 237, 0.72)',
                          fontSize: 12,
                          fontWeight: 500,
                          cursor: 'pointer',
                        }}
                      >
                        <span>✕ Cancel</span>
                      </button>
                    </div>
                  )}

                  {/* Pending On-Device ZK Proof Authorization Card */}
                  {renderPendingZkIntentsBanner()}
                </>
              )}
            />
        </div>

        {/* Bottom Composer centered cleanly at 640px max-width */}
        <div style={{ width: '100%', maxWidth: 640, margin: '0 auto' }}>
          <ComposerBar
            audioPermission={audioPermission}
            requestingAudio={requestingAudio}
            onRequestAudio={stableRequestAudio}
            onStartVoice={stableStartVoice}
            onSendPrompt={stableSendPrompt}
            isAuthenticated={Boolean(authSession)}
            isLiveActive={isLiveActive}
            isStandbyWake={isStandbyWake}
            isLiveConnecting={isLiveConnecting}
            aiState={aiState}
            interactionLevel={interactionLevel}
            orbPaused={Boolean(
              accountModalOpen || editingAgentVoiceModal || deleteAgentModalOpen
            )}
          />
        </div>
      </main>

      {/* MINIMAL POPOVER DRAWER: RISK SEAL */}
      {activeDrawer === 'seal' && (
        <div
          className="luma-drawer"
          style={{
            position: 'fixed',
            top: 76,
            right: 32,
            width: 340,
            background: 'rgba(12, 16, 26, 0.92)',
            border: '1px solid rgba(255,255,255,0.12)',
            borderRadius: 20,
            padding: 22,
            backdropFilter: 'blur(8px)',
            zIndex: 40,
            boxShadow: '0 24px 60px rgba(0,0,0,0.65)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
            <span style={{ fontSize: 14, fontWeight: 600 }}>Risk Policy Seal</span>
            <button
              onClick={() => setActiveDrawer('none')}
              style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer' }}
            >
              ✕
            </button>
          </div>
          <p style={{ fontSize: 12, color: '#94a3b8', lineHeight: 1.5, marginBottom: 16 }}>
            Updates your on-chain <code>IIdentityV2</code> policy spending cap on Sui Testnet.
          </p>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="number"
              step="0.05"
              min="0.05"
              value={maxBudgetSui}
              onChange={(e) => setMaxBudgetSui(e.target.value)}
              style={{
                width: 80,
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.12)',
                color: '#fff',
                padding: '9px 12px',
                borderRadius: 12,
                fontSize: 13,
              }}
            />
            <button
              onClick={handleCreateAndSyncPolicy}
              disabled={signingPolicy}
              style={{
                flex: 1,
                background: 'linear-gradient(135deg, #60a5fa, #c084fc)',
                color: '#05060a',
                border: 'none',
                borderRadius: 12,
                fontWeight: 600,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              {signingPolicy ? 'Signing...' : `Sign ${maxBudgetSui} SUI Seal`}
            </button>
          </div>
        </div>
      )}

      {/* MINIMAL POPOVER DRAWER: UNIQUE PER-WALLET IWALLET VAULT */}
      {activeDrawer === 'wallet' && (
        <div
          className="luma-drawer"
          style={{
            position: 'fixed',
            top: 76,
            right: 32,
            width: 380,
            background: 'rgba(12, 16, 26, 0.94)',
            border: '1px solid rgba(255,255,255,0.12)',
            borderRadius: 20,
            padding: 22,
            backdropFilter: 'blur(8px)',
            zIndex: 40,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            boxShadow: '0 24px 60px rgba(0,0,0,0.65)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 14, fontWeight: 600 }}>
              {agentPortfolio?.hasIWallet
                ? `Unique iWallet — ${agentPortfolio.agentName}`
                : 'Create Unique iWallet for Connected Wallet'}
            </span>
            <button
              onClick={() => setActiveDrawer('none')}
              style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer' }}
            >
              ✕
            </button>
          </div>

          {verifiedIdentityId && (
            <div
              style={{
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid rgba(255,255,255,0.08)',
                borderRadius: 12,
                padding: '10px 12px',
                fontSize: 12,
                color: '#94a3b8',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
                <div
                  style={{
                    background: 'rgba(16, 185, 129, 0.08)',
                    border: '1px solid rgba(52, 211, 153, 0.28)',
                    borderRadius: 10,
                    padding: '8px 10px',
                    fontSize: 11,
                    color: '#a7f3d0',
                    lineHeight: 1.45,
                  }}
                >
                  <strong>✓ On-Chain Verified IIdentityV2:</strong> Verified directly on Sui Testnet (
                  <code>::prototype::IIdentityV2</code>)
                  {verifiedPasskeyOwner ? (
                    <>
                      {' '}
                      • Passkey Owner: <code>{shortAddr(verifiedPasskeyOwner)}</code>
                    </>
                  ) : null}
                  . Fund from your Slush wallet via your <code>.{SUINS_PARENT_DOMAIN}</code> subdomain or object ID.
                </div>

              {(agentPortfolio?.suinsName ||
                serverStatus?.iwalletSuinsName ||
                authSession?.iwalletSuinsName) && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    paddingBottom: 8,
                    borderBottom: '1px solid rgba(255,255,255,0.07)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>Agent SuiNS (.{SUINS_PARENT_DOMAIN}):</span>
                    <button
                      type="button"
                      onClick={() => {
                        const suinsVal = String(
                          agentPortfolio?.suinsName ||
                            serverStatus?.iwalletSuinsName ||
                            authSession?.iwalletSuinsName ||
                            ''
                        );
                        navigator.clipboard.writeText(suinsVal);
                        setCopiedReceiptField(suinsVal);
                        setTimeout(() => setCopiedReceiptField(''), 1500);
                      }}
                      style={{
                        background: 'rgba(110, 231, 183, 0.14)',
                        border: '1px solid rgba(110, 231, 183, 0.35)',
                        color: '#6ee7b7',
                        borderRadius: 6,
                        padding: '2px 8px',
                        fontSize: 10,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {copiedReceiptField ===
                      (agentPortfolio?.suinsName ||
                        serverStatus?.iwalletSuinsName ||
                        authSession?.iwalletSuinsName)
                        ? '✓ Copied'
                        : 'Copy SuiNS'}
                    </button>
                  </div>
                  <div
                    style={{
                      color: '#6ee7b7',
                      fontFamily: 'monospace',
                      fontSize: 12,
                      fontWeight: 600,
                      userSelect: 'all',
                    }}
                  >
                    {agentPortfolio?.suinsName ||
                      serverStatus?.iwalletSuinsName ||
                      authSession?.iwalletSuinsName}
                  </div>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>On-Chain IIdentityV2 Object:</span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(verifiedIdentityId);
                    setCopiedReceiptField(verifiedIdentityId);
                    setTimeout(() => setCopiedReceiptField(''), 1500);
                  }}
                  style={{
                    background: 'rgba(56, 189, 248, 0.14)',
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                    color: '#7dd3fc',
                    borderRadius: 6,
                    padding: '2px 8px',
                    fontSize: 10,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {copiedReceiptField === verifiedIdentityId ? '✓ Copied' : 'Copy Object ID'}
                </button>
              </div>
              <div
                style={{
                  color: '#e2e8f0',
                  fontFamily: 'monospace',
                  fontSize: 11,
                  wordBreak: 'break-all',
                  userSelect: 'all',
                }}
              >
                {verifiedIdentityId}
              </div>
            </div>
          )}

          {!agentPortfolio?.hasIWallet ? (
            <form
              onSubmit={handleProvisionNewBot}
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              <p style={{ fontSize: 12, color: '#cbd5e1', margin: 0, lineHeight: 1.5 }}>
                This connected wallet does not have its own unique iWallet (`IIdentityV2` ZK Vault)
                yet. Ask the platform by voice/chat (e.g. <em>&ldquo;Create my iWallet&rdquo;</em>)
                or click below to mint one isolated to your wallet address.
              </p>
              <input
                value={newBotNameInput}
                onChange={(e) => setNewBotNameInput(e.target.value)}
                placeholder={
                  agentPortfolio?.suggestedAgentName
                    ? `Optional name (default: ${agentPortfolio.suggestedAgentName})`
                    : 'Optional custom iWallet name'
                }
                style={{
                  background: 'rgba(255,255,255,0.05)',
                  border: '1px solid rgba(255,255,255,0.1)',
                  borderRadius: 12,
                  padding: '10px 12px',
                  color: '#f8fafc',
                  fontSize: 12,
                }}
              />
              <button
                type="submit"
                disabled={provisioningBot || !effectiveUserAddress}
                style={{
                  background: 'linear-gradient(135deg, #38bdf8, #818cf8)',
                  color: '#05060a',
                  border: 'none',
                  borderRadius: 12,
                  padding: '11px 14px',
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                {provisioningBot
                  ? 'Minting Unique IIdentityV2 Vault...'
                  : '✨ Create My Unique iWallet'}
              </button>
            </form>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div
                style={{
                  background: 'rgba(56, 189, 248, 0.06)',
                  border: '1px solid rgba(56, 189, 248, 0.2)',
                  borderRadius: 12,
                  padding: '10px 12px',
                  fontSize: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#94a3b8' }}>Vault Object (IIdentityV2):</span>
                  <a
                    href={`https://suiscan.xyz/testnet/object/${agentPortfolio.identityId}`}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: '#7dd3fc', fontFamily: 'monospace', textDecoration: 'none' }}
                  >
                    {shortAddr(agentPortfolio.identityId)} ↗
                  </a>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#94a3b8' }}>Vault SUI Balance:</span>
                  <span style={{ color: '#f8fafc', fontWeight: 600 }}>
                    {(agentPortfolio.sui?.balanceSui ?? 0).toFixed(4)} SUI
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#94a3b8' }}>Vault USDC Balance:</span>
                  <span style={{ color: '#f8fafc', fontWeight: 600 }}>
                    {agentPortfolio.usdc?.formattedBalance ?? '0.00 USDC'}
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="number"
                  step="0.05"
                  value={depositAmount}
                  onChange={(e) => setDepositAmount(e.target.value)}
                  placeholder="Amount (SUI)"
                  style={{
                    width: 110,
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    borderRadius: 10,
                    padding: '9px 10px',
                    color: '#f8fafc',
                    fontSize: 12,
                  }}
                />
                <button
                  type="button"
                  disabled={depositingAsset}
                  onClick={() => executeAmbientDepositToIWallet('SUI', depositAmount || '0.1')}
                  style={{
                    flex: 1,
                    background: 'rgba(110, 231, 183, 0.14)',
                    border: '1px solid rgba(110, 231, 183, 0.35)',
                    color: '#6ee7b7',
                    borderRadius: 10,
                    padding: '9px 12px',
                    fontWeight: 600,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  {depositingAsset ? 'Depositing...' : `Deposit ${depositAmount || '0.1'} SUI ↙`}
                </button>
              </div>

              {/* Send Funds from iWallet (Groth16 ZK Proof) */}
              <form
                onSubmit={handleAgentSendAsset}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  paddingTop: 10,
                  borderTop: '1px solid rgba(255,255,255,0.08)',
                }}
              >
                <span style={{ fontSize: 11, fontWeight: 600, color: '#cbd5e1' }}>
                  Send Funds from iWallet (Groth16 ZK Proof)
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <select
                    value={transferAsset}
                    onChange={(e) => setTransferAsset(e.target.value)}
                    style={{
                      background: 'rgba(255,255,255,0.05)',
                      border: '1px solid rgba(255,255,255,0.1)',
                      borderRadius: 10,
                      padding: '8px 10px',
                      color: '#f8fafc',
                      fontSize: 12,
                    }}
                  >
                    <option value="SUI">SUI</option>
                    <option value="USDC">USDC</option>
                    {agentPortfolio.tokens?.map((t) => (
                      <option key={t.coinType} value={t.symbol}>
                        {t.symbol}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={transferAmount}
                    onChange={(e) => setTransferAmount(e.target.value)}
                    placeholder="Amount (e.g. 0.05 or ALL)"
                    style={{
                      flex: 1,
                      background: 'rgba(255,255,255,0.05)',
                      border: '1px solid rgba(255,255,255,0.1)',
                      borderRadius: 10,
                      padding: '8px 10px',
                      color: '#f8fafc',
                      fontSize: 12,
                    }}
                  />
                </div>
                <input
                  type="text"
                  value={transferRecipient}
                  onChange={(e) => setTransferRecipient(e.target.value)}
                  placeholder={`Recipient 0x... (default: ${shortAddr(effectiveUserAddress || '')})`}
                  style={{
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    borderRadius: 10,
                    padding: '8px 10px',
                    color: '#f8fafc',
                    fontSize: 12,
                    fontFamily: 'monospace',
                  }}
                />
                <button
                  type="submit"
                  disabled={sendingAsset}
                  style={{
                    background: 'linear-gradient(135deg, #ff8a2b, #f97316)',
                    border: 'none',
                    color: '#05060a',
                    borderRadius: 10,
                    padding: '9px 12px',
                    fontWeight: 700,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  {sendingAsset ? 'Proving & Sending...' : `Send ${transferAmount || '0.05'} ${transferAsset} ↗`}
                </button>
              </form>
            </div>
          )}
        </div>
      )}

      {/* MINIMAL POPOVER DRAWER: LAUNCH TOKEN FORM */}
      {activeDrawer === 'launch' && (
        <form
          onSubmit={handleLaunchFormSubmit}
          style={{
            position: 'fixed',
            top: 76,
            right: 32,
            width: 360,
            background: 'rgba(12, 16, 26, 0.92)',
            border: '1px solid rgba(255,255,255,0.12)',
            borderRadius: 20,
            padding: 22,
            backdropFilter: 'blur(8px)',
            zIndex: 40,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            boxShadow: '0 24px 60px rgba(0,0,0,0.65)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 14, fontWeight: 600 }}>Launch Token & Open Tunnel</span>
            <button
              type="button"
              onClick={() => setActiveDrawer('none')}
              style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer' }}
            >
              ✕
            </button>
          </div>

          <input
            value={tokenSymbol}
            onChange={(e) => setTokenSymbol(e.target.value)}
            placeholder="Symbol (e.g. SUIAGENT)"
            required
            style={{
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.1)',
              color: '#fff',
              padding: '10px 12px',
              borderRadius: 12,
              fontSize: 13,
            }}
          />
          <input
            value={tokenName}
            onChange={(e) => setTokenName(e.target.value)}
            placeholder="Token Name"
            required
            style={{
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.1)',
              color: '#fff',
              padding: '10px 12px',
              borderRadius: 12,
              fontSize: 13,
            }}
          />
          <input
            value={tokenDesc}
            onChange={(e) => setTokenDesc(e.target.value)}
            placeholder="Description"
            required
            style={{
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.1)',
              color: '#fff',
              padding: '10px 12px',
              borderRadius: 12,
              fontSize: 13,
            }}
          />
          <input
            value={logoUrl}
            onChange={(e) => setLogoUrl(e.target.value)}
            placeholder="Logo URL"
            required
            style={{
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.1)',
              color: '#fff',
              padding: '10px 12px',
              borderRadius: 12,
              fontSize: 13,
            }}
          />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 12, color: '#94a3b8' }}>Initial Tunnel Seed (SUI)</span>
            <input
              type="number"
              step="0.05"
              min="0.01"
              value={fundingAmountSui}
              onChange={(e) => setFundingAmountSui(e.target.value)}
              required
              style={{
                width: 96,
                background: 'rgba(255,255,255,0.04)',
                border: '1px solid rgba(255,255,255,0.1)',
                color: '#fff',
                padding: '8px 12px',
                borderRadius: 12,
                fontSize: 13,
              }}
            />
          </div>
          <button
            type="submit"
            disabled={launching}
            style={{
              background: '#f8fafc',
              color: '#05060a',
              border: 'none',
              padding: '11px',
              borderRadius: 12,
              fontWeight: 600,
              fontSize: 13,
              cursor: 'pointer',
              marginTop: 4,
            }}
          >
            {launching ? 'Launching...' : 'Deploy & Open Tunnel'}
          </button>
        </form>
      )}

      {/* MINIMAL POPOVER DRAWER: BONDING CURVE GRAPH & MULTI-AGENT MARKET TERMINAL */}
      {activeDrawer === 'market' && (
        <div
          style={{
            position: 'fixed',
            top: 76,
            right: 32,
            width: 460,
            maxHeight: '82vh',
            background: 'rgba(10, 14, 24, 0.95)',
            border: '1px solid rgba(96, 165, 250, 0.22)',
            borderRadius: 22,
            padding: 20,
            backdropFilter: 'blur(8px)',
            zIndex: 40,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            boxShadow: '0 28px 70px rgba(0,0,0,0.75)',
            overflowY: 'auto',
          }}
        >
          {/* Drawer Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: '#34d399',
                  boxShadow: '0 0 10px #34d399',
                }}
              />
              <span style={{ fontSize: 14, fontWeight: 700, letterSpacing: '-0.01em' }}>
                Bonding Curve & Multi-Agent Terminal
              </span>
            </div>
            <button
              onClick={() => setActiveDrawer('none')}
              style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer' }}
            >
              ✕
            </button>
          </div>

          {/* Connected Wallet Filter Toggle */}
          {currentAccount?.address && (
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                onClick={() => {
                  setOnlyMyAddress(true);
                  fetchMarketFeed(currentAccount.address, false);
                }}
                style={{
                  flex: 1,
                  background: onlyMyAddress ? 'rgba(168,85,247,0.18)' : 'rgba(255,255,255,0.03)',
                  border: onlyMyAddress
                    ? '1px solid rgba(168,85,247,0.45)'
                    : '1px solid rgba(255,255,255,0.08)',
                  color: onlyMyAddress ? '#c084fc' : '#94a3b8',
                  padding: '5px 10px',
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                👛 My Wallet Coins ({shortAddr(currentAccount.address)})
              </button>
              <button
                type="button"
                onClick={() => {
                  setOnlyMyAddress(false);
                  fetchMarketFeed(currentAccount.address, true);
                }}
                style={{
                  flex: 1,
                  background: !onlyMyAddress ? 'rgba(56,189,248,0.16)' : 'rgba(255,255,255,0.03)',
                  border: !onlyMyAddress
                    ? '1px solid rgba(56,189,248,0.4)'
                    : '1px solid rgba(255,255,255,0.08)',
                  color: !onlyMyAddress ? '#38bdf8' : '#94a3b8',
                  padding: '5px 10px',
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                🌐 All Multi-Agent Tokens
              </button>
            </div>
          )}

          {filteredTokens.length === 0 || !activeToken ? (
            <div
              style={{
                padding: '28px 16px',
                textAlign: 'center',
                background: 'rgba(255,255,255,0.02)',
                borderRadius: 16,
                border: '1px dashed rgba(255,255,255,0.1)',
              }}
            >
              <p style={{ fontSize: 13, color: '#94a3b8', marginBottom: 12 }}>
                {currentAccount?.address
                  ? `No meme coins launched by iWallet ${shortAddr(currentAccount.address)} yet.`
                  : 'Complete Passkey Onboarding to provision your iWallet and launch meme coins.'}
              </p>
              <button
                onClick={() => setActiveDrawer('launch')}
                style={{
                  background: 'linear-gradient(135deg, #60a5fa, #c084fc)',
                  color: '#05060a',
                  border: 'none',
                  padding: '8px 16px',
                  borderRadius: 999,
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                + Launch First Token
              </button>
            </div>
          ) : (
            <>
              {/* Token Selector Pills */}
              <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
                {filteredTokens.map((t) => {
                    const isSel = t.token_symbol === activeToken.token_symbol;
                    const isMine =
                      currentAccount?.address &&
                      t.creator_address?.toLowerCase() === currentAccount.address.toLowerCase();
                    return (
                      <button
                        key={t.id}
                        onClick={() => setSelectedTokenSymbol(t.token_symbol)}
                        style={{
                          background: isSel
                            ? 'linear-gradient(135deg, rgba(56,189,248,0.25), rgba(168,85,247,0.25))'
                            : 'rgba(255,255,255,0.04)',
                          border: isSel
                            ? '1px solid rgba(56,189,248,0.5)'
                            : '1px solid rgba(255,255,255,0.08)',
                          color: isSel ? '#f8fafc' : '#94a3b8',
                          padding: '6px 12px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        ${t.token_symbol}{' '}
                        {isMine && <span style={{ color: '#c084fc' }}>★ </span>}
                        <span style={{ opacity: 0.7, fontWeight: 400 }}>
                          ({t.reserveSui.toFixed(2)} SUI)
                        </span>
                      </button>
                    );
                  })}
              </div>

              {/* Token Headline & Live Telemetry KPIs */}
              <div
                style={{
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  borderRadius: 16,
                  padding: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <div style={{ fontSize: 16, fontWeight: 700, color: '#f8fafc' }}>
                      ${activeToken.token_symbol}{' '}
                      <span style={{ fontSize: 12, fontWeight: 400, color: '#94a3b8' }}>
                        {activeToken.token_name}
                      </span>
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 8,
                        marginTop: 4,
                        fontSize: 11,
                        fontFamily: 'monospace',
                      }}
                    >
                      {activeToken.tunnel_object_id && (
                        <a
                          href={`https://suiscan.xyz/testnet/object/${activeToken.tunnel_object_id}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: '#38bdf8', textDecoration: 'underline' }}
                          title={activeToken.tunnel_object_id}
                        >
                          Tunnel: {shortAddr(activeToken.tunnel_object_id)} ↗
                        </a>
                      )}
                      {activeToken.publish_digest && (
                        <a
                          href={`https://suiscan.xyz/testnet/tx/${activeToken.publish_digest}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: '#a78bfa', textDecoration: 'underline' }}
                          title={`Publish Tx: ${activeToken.publish_digest}`}
                        >
                          Publish Tx ↗
                        </a>
                      )}
                      {activeToken.tunnel_digest && (
                        <a
                          href={`https://suiscan.xyz/testnet/tx/${activeToken.tunnel_digest}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: '#34d399', textDecoration: 'underline' }}
                          title={`Open Tunnel Tx: ${activeToken.tunnel_digest}`}
                        >
                          Tunnel Tx ↗
                        </a>
                      )}
                      {serverStatus?.agentAddress && (
                        <a
                          href={`https://suiscan.xyz/testnet/account/${serverStatus.agentAddress}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: '#cbd5e1', textDecoration: 'underline' }}
                          title={`Agent Wallet on Suiscan Testnet: ${serverStatus.agentAddress}`}
                        >
                          Agent: {shortAddr(serverStatus.agentAddress)} ↗
                        </a>
                      )}
                      {currentAccount?.address && (
                        <a
                          href={`https://suiscan.xyz/testnet/object/${currentAccount.address}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: '#93c5fd', textDecoration: 'underline' }}
                          title={`Your iWallet (IIdentityV2) on Suiscan Testnet: ${currentAccount.address}`}
                        >
                          iWallet: {shortAddr(currentAccount.address)} ↗
                        </a>
                      )}
                    </div>
                  </div>
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      letterSpacing: '0.06em',
                      padding: '4px 9px',
                      borderRadius: 999,
                      background:
                        activeToken.status === 'ACTIVE_TUNNEL'
                          ? 'rgba(52, 211, 153, 0.14)'
                          : 'rgba(96, 165, 250, 0.14)',
                      color: activeToken.status === 'ACTIVE_TUNNEL' ? '#34d399' : '#60a5fa',
                      border: '1px solid rgba(52, 211, 153, 0.3)',
                    }}
                  >
                    {activeToken.status}
                  </span>
                </div>

                {/* 3 KPI Boxes */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                  <div
                    style={{
                      background: 'rgba(5,6,10,0.65)',
                      padding: '8px 10px',
                      borderRadius: 10,
                      border: '1px solid rgba(255,255,255,0.05)',
                    }}
                  >
                    <div style={{ fontSize: 10, color: '#64748b' }}>Spot Price</div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: '#e2e8f0', marginTop: 2 }}>
                      {activeToken.spotPriceSui.toExponential(3)} SUI
                    </div>
                  </div>
                  <div
                    style={{
                      background: 'rgba(5,6,10,0.65)',
                      padding: '8px 10px',
                      borderRadius: 10,
                      border: '1px solid rgba(255,255,255,0.05)',
                    }}
                  >
                    <div style={{ fontSize: 10, color: '#64748b' }}>Curve Reserve</div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: '#38bdf8', marginTop: 2 }}>
                      {activeToken.reserveSui.toFixed(3)} SUI
                    </div>
                  </div>
                  <div
                    style={{
                      background: 'rgba(5,6,10,0.65)',
                      padding: '8px 10px',
                      borderRadius: 10,
                      border: '1px solid rgba(255,255,255,0.05)',
                    }}
                  >
                    <div style={{ fontSize: 10, color: '#64748b' }}>Implied MCap</div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: '#c084fc', marginTop: 2 }}>
                      {activeToken.marketCapSui.toFixed(2)} SUI
                    </div>
                  </div>
                </div>

                {/* 500 SUI Cetus Graduation Progress Bar */}
                <div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 11,
                      color: '#94a3b8',
                      marginBottom: 5,
                    }}
                  >
                    <span>Cetus CLMM Graduation Target (500 SUI)</span>
                    <span style={{ color: '#34d399', fontWeight: 600 }}>
                      {activeToken.graduationProgressPct.toFixed(2)}%
                    </span>
                  </div>
                  <div
                    style={{
                      height: 7,
                      width: '100%',
                      background: 'rgba(255,255,255,0.06)',
                      borderRadius: 999,
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        height: '100%',
                        width: `${Math.max(3, activeToken.graduationProgressPct)}%`,
                        background: 'linear-gradient(90deg, #38bdf8, #a855f7, #34d399)',
                        borderRadius: 999,
                        transition: 'width 0.4s ease',
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Graph Mode Switcher: Curve Math vs Trade History vs Agent Discovery API */}
              <div style={{ display: 'flex', gap: 6 }}>
                {(
                  [
                    { id: 'curve', label: '📈 Bonding Curve (x·y=k)' },
                    { id: 'history', label: '⚡ TVL Chart' },
                    { id: 'agent-api', label: '🤖 Agent Discovery Feed' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setChartTab(tab.id)}
                    style={{
                      flex: 1,
                      background:
                        chartTab === tab.id ? 'rgba(96,165,250,0.16)' : 'rgba(255,255,255,0.03)',
                      border:
                        chartTab === tab.id
                          ? '1px solid rgba(96,165,250,0.4)'
                          : '1px solid rgba(255,255,255,0.07)',
                      color: chartTab === tab.id ? '#93c5fd' : '#94a3b8',
                      padding: '7px 8px',
                      borderRadius: 10,
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Interactive Graph / Agent Feed Viewport */}
              <div
                style={{
                  background: '#05070e',
                  border: '1px solid rgba(255,255,255,0.08)',
                  borderRadius: 16,
                  padding: 12,
                }}
              >
                {chartTab === 'curve' && renderBondingCurveSvg(activeToken)}
                {chartTab === 'history' && renderTradeHistorySvg(activeToken)}
                {chartTab === 'agent-api' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <span style={{ fontSize: 11, color: '#94a3b8' }}>
                        Other AI Agents can discover & trade via MCP or REST:
                      </span>
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(
                            JSON.stringify(activeToken.agentTradeSpec, null, 2)
                          );
                          setCopiedSpec(true);
                          setTimeout(() => setCopiedSpec(false), 1800);
                        }}
                        style={{
                          background: 'rgba(56,189,248,0.15)',
                          border: '1px solid rgba(56,189,248,0.35)',
                          color: '#38bdf8',
                          padding: '3px 9px',
                          borderRadius: 8,
                          fontSize: 10,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {copiedSpec ? '✓ Copied JSON' : 'Copy Agent Payload'}
                      </button>
                    </div>
                    <pre
                      style={{
                        fontSize: 10,
                        color: '#a5b4fc',
                        background: 'rgba(255,255,255,0.02)',
                        padding: 10,
                        borderRadius: 10,
                        overflowX: 'auto',
                        maxHeight: 140,
                        lineHeight: 1.45,
                      }}
                    >
                      {JSON.stringify(
                        {
                          feedEndpoint: `${getBackendBaseUrl()}/api/tokens?symbol=${activeToken.token_symbol}`,
                          mcpTool: 'get_token_market_feed',
                          ...activeToken.agentTradeSpec,
                        },
                        null,
                        2
                      )}
                    </pre>
                  </div>
                )}
              </div>

              {/* One-Click Autonomous Agent Trade Controls */}
              <div
                style={{
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  borderRadius: 16,
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <span style={{ fontSize: 11, color: '#94a3b8', fontWeight: 500 }}>
                    Instant Tunnel Trade (SUI)
                  </span>
                  <div style={{ display: 'flex', gap: 5 }}>
                    {['0.02', '0.05', '0.1', '0.25'].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setTradeAmountSui(preset)}
                        style={{
                          background:
                            tradeAmountSui === preset
                              ? 'rgba(56,189,248,0.2)'
                              : 'rgba(255,255,255,0.05)',
                          border: '1px solid rgba(255,255,255,0.1)',
                          color: tradeAmountSui === preset ? '#38bdf8' : '#cbd5e1',
                          padding: '3px 8px',
                          borderRadius: 6,
                          fontSize: 10,
                          cursor: 'pointer',
                        }}
                      >
                        {preset} SUI
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="number"
                    step="0.01"
                    min="0.005"
                    value={tradeAmountSui}
                    onChange={(e) => setTradeAmountSui(e.target.value)}
                    style={{
                      width: 82,
                      background: 'rgba(5,6,10,0.8)',
                      border: '1px solid rgba(255,255,255,0.12)',
                      color: '#fff',
                      padding: '8px 10px',
                      borderRadius: 10,
                      fontSize: 12,
                    }}
                  />
                  <button
                    type="button"
                    disabled={tradingAction !== null || activeToken.status !== 'ACTIVE_TUNNEL'}
                    onClick={() => handleAgentCurveTrade('BUY', activeToken)}
                    style={{
                      flex: 1,
                      background: 'linear-gradient(135deg, #10b981, #059669)',
                      color: '#05060a',
                      border: 'none',
                      borderRadius: 10,
                      fontWeight: 700,
                      fontSize: 12,
                      cursor: 'pointer',
                      padding: '8px 10px',
                    }}
                    title="Agent proves Groth16 authorization and buys from your IIdentityV2 vault"
                  >
                    {tradingAction === 'BUY' ? 'Buying...' : `⚡ Buy (${tradeAmountSui} SUI)`}
                  </button>
                  <button
                    type="button"
                    disabled={tradingAction !== null || activeToken.status !== 'ACTIVE_TUNNEL'}
                    onClick={() => handleAgentCurveTrade('SELL', activeToken)}
                    style={{
                      flex: 1,
                      background: 'rgba(244, 63, 94, 0.16)',
                      color: '#fda4af',
                      border: '1px solid rgba(244, 63, 94, 0.35)',
                      borderRadius: 10,
                      fontWeight: 600,
                      fontSize: 12,
                      cursor: 'pointer',
                      padding: '8px 10px',
                    }}
                    title="Agent proves Groth16 authorization to sell tokens back to the curve"
                  >
                    {tradingAction === 'SELL' ? 'Selling...' : '⚡ Sell to Curve'}
                  </button>
                </div>

                {/* Secondary Autonomous Agent Trade Buttons */}
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    disabled={tradingAction !== null || activeToken.status !== 'ACTIVE_TUNNEL'}
                    onClick={() => handleDirectCurveTrade('BUY', activeToken)}
                    style={{
                      flex: 1,
                      background: 'rgba(56, 189, 248, 0.12)',
                      color: '#38bdf8',
                      border: '1px solid rgba(56, 189, 248, 0.3)',
                      borderRadius: 10,
                      fontWeight: 600,
                      fontSize: 11,
                      cursor: 'pointer',
                      padding: '6px 10px',
                    }}
                    title="Autonomous AI Agent wallet executes on Sui Testnet"
                  >
                    {tradingAction === 'BUY' ? 'Agent Buying...' : `🤖 Agent Auto-Buy`}
                  </button>
                  <button
                    type="button"
                    disabled={tradingAction !== null || activeToken.status !== 'ACTIVE_TUNNEL'}
                    onClick={() => handleDirectCurveTrade('SELL', activeToken)}
                    style={{
                      flex: 1,
                      background: 'rgba(168, 85, 247, 0.12)',
                      color: '#c084fc',
                      border: '1px solid rgba(168, 85, 247, 0.3)',
                      borderRadius: 10,
                      fontWeight: 600,
                      fontSize: 11,
                      cursor: 'pointer',
                      padding: '6px 10px',
                    }}
                    title="Autonomous AI Agent wallet sells back to the curve"
                  >
                    {tradingAction === 'SELL' ? 'Agent Selling...' : '🤖 Agent Auto-Sell'}
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    disabled={tradingAction !== null || activeToken.status !== 'ACTIVE_TUNNEL'}
                    onClick={() => handleAgentCurveTrade('CLOSE', activeToken)}
                    style={{
                      flex: 1,
                      background: 'rgba(255,255,255,0.04)',
                      color: '#94a3b8',
                      border: '1px solid rgba(255,255,255,0.1)',
                      borderRadius: 10,
                      fontSize: 11,
                      padding: '7px 10px',
                      cursor: 'pointer',
                    }}
                  >
                    {tradingAction === 'CLOSE'
                      ? 'Settling...'
                      : 'Settle & Close Tunnel'}
                  </button>
                  <button
                    type="button"
                    disabled={tradingAction !== null || !activeToken.isGraduated}
                    onClick={() => handleAgentCurveTrade('GRADUATE', activeToken)}
                    style={{
                      flex: 1,
                      background: activeToken.isGraduated
                        ? 'linear-gradient(135deg, #38bdf8, #a855f7)'
                        : 'rgba(255,255,255,0.03)',
                      color: activeToken.isGraduated ? '#05060a' : '#475569',
                      border: '1px solid rgba(255,255,255,0.08)',
                      borderRadius: 10,
                      fontSize: 11,
                      fontWeight: 600,
                      padding: '7px 10px',
                      cursor: activeToken.isGraduated ? 'pointer' : 'not-allowed',
                    }}
                    title="Unlocks automatically when BondingCurveTunnel reaches 500 SUI"
                  >
                    🎓 Graduate to Cetus
                  </button>
                </div>

                {/* Live On-Chain Testnet Transactions Peculiar to Connected Address & Tunnel */}
                {activeToken.trades && activeToken.trades.length > 0 && (
                  <div
                    style={{
                      marginTop: 4,
                      paddingTop: 8,
                      borderTop: '1px solid rgba(255,255,255,0.08)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 10,
                        color: '#94a3b8',
                        fontWeight: 600,
                      }}
                    >
                      <span>
                        {onlyMyAddress && currentAccount?.address
                          ? `Transactions for ${shortAddr(currentAccount.address)}`
                          : 'On-Chain Testnet Transactions (Suiscan)'}
                      </span>
                      <span>Click Digest to Verify ↗</span>
                    </div>
                    <div
                      style={{
                        maxHeight: 110,
                        overflowY: 'auto',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      {[...activeToken.trades]
                        .reverse()
                        .filter(
                          (tr) =>
                            !onlyMyAddress ||
                            !currentAccount?.address ||
                            tr.trader?.toLowerCase() === currentAccount.address.toLowerCase()
                        )
                        .map((tr) => {
                          const isMyTx =
                            currentAccount?.address &&
                            tr.trader?.toLowerCase() === currentAccount.address.toLowerCase();
                          return (
                            <div
                              key={tr.id}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                fontSize: 10,
                                padding: '4px 8px',
                                borderRadius: 6,
                                background: isMyTx
                                  ? 'rgba(56, 189, 248, 0.1)'
                                  : 'rgba(255, 255, 255, 0.02)',
                                border: isMyTx
                                  ? '1px solid rgba(56, 189, 248, 0.25)'
                                  : '1px solid rgba(255, 255, 255, 0.04)',
                              }}
                            >
                              <span style={{ color: '#e2e8f0' }}>
                                <strong
                                  style={{
                                    color:
                                      tr.side === 'BUY'
                                        ? '#34d399'
                                        : tr.side === 'SELL'
                                        ? '#f43f5e'
                                        : '#60a5fa',
                                  }}
                                >
                                  {tr.side}
                                </strong>{' '}
                                {(Number(tr.sui_amount_mist) / 1_000_000_000).toFixed(3)} SUI •{' '}
                                <span style={{ color: isMyTx ? '#38bdf8' : '#94a3b8' }}>
                                  {isMyTx ? '👛 You' : shortAddr(tr.trader)}
                                </span>
                              </span>
                              {tr.tx_digest && (
                                <a
                                  href={`https://suiscan.xyz/testnet/tx/${tr.tx_digest}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  style={{
                                    color: '#93c5fd',
                                    fontFamily: 'monospace',
                                    textDecoration: 'underline',
                                  }}
                                >
                                  {shortAddr(tr.tx_digest)} ↗
                                </a>
                              )}
                            </div>
                          );
                        })}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* MINIMAL POPOVER DRAWER: EXECUTION LOGS */}
      {activeDrawer === 'logs' && (
        <div
          style={{
            position: 'fixed',
            top: 76,
            right: 32,
            width: 420,
            maxHeight: '72vh',
            background: 'rgba(12, 16, 26, 0.94)',
            border: '1px solid rgba(255,255,255,0.12)',
            borderRadius: 20,
            padding: 20,
            backdropFilter: 'blur(8px)',
            zIndex: 40,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            boxShadow: '0 24px 60px rgba(0,0,0,0.65)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: '#94a3b8' }}>
              MCP Execution Activity
            </span>
            <button
              onClick={() => setActiveDrawer('none')}
              style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer' }}
            >
              ✕
            </button>
          </div>
          <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
            {renderPendingZkIntentsBanner(true)}
            {messages.map((m, i) => (
              <div
                key={i}
                style={{
                  fontSize: 12,
                  lineHeight: 1.5,
                  padding: '10px 12px',
                  borderRadius: 12,
                  background:
                    m.role === 'user' ? 'rgba(96,165,250,0.12)' : 'rgba(255,255,255,0.03)',
                  color: '#e2e8f0',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {m.text}
                {m.receipts?.map((r, ri) => (
                  <div
                    key={ri}
                    onClick={() => setLatestReceipt(r)}
                    style={{
                      marginTop: 8,
                      padding: 10,
                      borderRadius: 10,
                      background: 'rgba(16, 185, 129, 0.08)',
                      border: '1px solid rgba(52, 211, 153, 0.3)',
                      cursor: 'pointer',
                    }}
                    title="Click to view full receipt on main stage"
                  >
                    <div style={{ fontWeight: 700, color: '#34d399', fontSize: 11 }}>
                      🧾 {r.title}
                    </div>
                    {r.transactions.map((tx, ti) => (
                      <div key={ti} style={{ fontSize: 10, color: '#93c5fd', fontFamily: 'monospace', marginTop: 4 }}>
                        {tx.label}: {tx.digest}
                      </div>
                    ))}
                  </div>
                ))}
                {(!m.receipts || m.receipts.length === 0) &&
                  m.steps?.map((s, si) => (
                    <pre
                      key={si}
                      style={{
                        marginTop: 8,
                        padding: 8,
                        borderRadius: 8,
                        background: '#05060a',
                        color: '#94a3b8',
                        fontSize: 11,
                        overflowX: 'auto',
                      }}
                    >
                      {`${s.tool}\n${s.result}`}
                    </pre>
                  ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SIGN-UP ONBOARDING MODAL: PASSKEY PROFILE (OWNER) + IIDENTITYV2 + .IWALLET.SUI + VOICE NAME */}
      {authSession &&
        (!hasVerifiedPasskey ||
          !authSession.iwalletIdentityId ||
          !authSession.iwalletSuinsName ||
          !authSession.agentCallName ||
          editingAgentVoiceModal) && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(4, 2, 0, 0.88)',
            zIndex: 85,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 18,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 465,
              background:
                'linear-gradient(180deg, rgba(22, 11, 5, 0.98) 0%, rgba(9, 4, 2, 0.99) 100%)',
              border: '1px solid rgba(255, 138, 43, 0.45)',
              borderRadius: 24,
              padding: 26,
              boxShadow: '0 28px 80px rgba(0, 0, 0, 0.88)',
              display: 'flex',
              flexDirection: 'column',
              gap: 15,
              color: '#fff7ed',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
              <div>
                <div style={{ fontSize: 18, fontWeight: 700 }}>
                  {!authSession.iwalletIdentityId || !authSession.iwalletSuinsName
                    ? 'Name Your Agent & iWallet'
                    : 'Rename or Edit Agent'}
                </div>
                <div
                  style={{
                    fontSize: 12.2,
                    color: 'rgba(255, 247, 237, 0.72)',
                    marginTop: 5,
                    lineHeight: 1.48,
                  }}
                >
                  Signed in via Google as{' '}
                  <strong>{authSession.googleName ? `${authSession.googleName} (${authSession.gmail})` : authSession.gmail}</strong>.
                  {!authSession.iwalletIdentityId || !authSession.iwalletSuinsName ? (
                    <>
                      {' '}Pick one unique person-like name — call your agent by that name, ask her to act for you, and receive funds at{' '}
                      <code>&lt;name&gt;.{SUINS_PARENT_DOMAIN}</code>.
                    </>
                  ) : (
                    <>
                      {' '}Edit the name below to atomically swap your <code>.{SUINS_PARENT_DOMAIN}</code> handle with Passkey confirmation (your <code>IIdentityV2</code> vault &amp; assets stay intact), or update voice pronunciation only.
                    </>
                  )}
                </div>
              </div>
              {editingAgentVoiceModal &&
              authSession.iwalletIdentityId &&
              authSession.iwalletSuinsName &&
              authSession.agentCallName ? (
                <button
                  type="button"
                  onClick={() => setEditingAgentVoiceModal(false)}
                  style={{
                    background: 'rgba(255,255,255,0.08)',
                    border: '1px solid rgba(255,255,255,0.18)',
                    color: '#fff7ed',
                    width: 28,
                    height: 28,
                    borderRadius: 999,
                    cursor: 'pointer',
                    fontSize: 12,
                    flexShrink: 0,
                  }}
                >
                  ✕
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleLogout}
                  style={{
                    background: 'rgba(244, 63, 94, 0.14)',
                    border: '1px solid rgba(244, 63, 94, 0.35)',
                    color: '#fda4af',
                    borderRadius: 999,
                    padding: '4px 10px',
                    cursor: 'pointer',
                    fontSize: 11,
                    fontWeight: 600,
                    flexShrink: 0,
                  }}
                >
                  Sign Out
                </button>
              )}
            </div>

            {(!hasVerifiedPasskey || !authSession.iwalletIdentityId || !authSession.iwalletSuinsName) && (
              <div
                style={{
                  background: hasVerifiedPasskey
                    ? 'rgba(16, 185, 129, 0.08)'
                    : 'rgba(245, 158, 11, 0.09)',
                  border: hasVerifiedPasskey
                    ? '1px solid rgba(52, 211, 153, 0.3)'
                    : '1px solid rgba(251, 191, 36, 0.35)',
                  borderRadius: 12,
                  padding: '9px 12px',
                  fontSize: 11.5,
                  color: hasVerifiedPasskey ? '#a7f3d0' : '#fde68a',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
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
                  <span>
                    Passkey Owner (<code>IIdentityV2.owner</code>):
                  </span>
                  <span
                    style={{
                      fontFamily: 'monospace',
                      color: hasVerifiedPasskey ? '#6ee7b7' : '#fcd34d',
                      fontWeight: 700,
                    }}
                  >
                    {hasVerifiedPasskey && authSession.passkeyAddress
                      ? `${shortAddr(authSession.passkeyAddress)} ✓`
                      : 'Passkey Not Created Yet (Will prompt WebAuthn)'}
                  </span>
                </div>
                {!hasVerifiedPasskey && (
                  <div style={{ fontSize: 10.8, color: 'rgba(255, 247, 237, 0.72)', lineHeight: 1.4 }}>
                    {typeof window !== 'undefined' && window.location.protocol === 'https:'
                      ? `HTTPS active (${window.location.hostname}) — Face ID / Touch ID & iPhone/Android Passkeys are ready when you click Create below.`
                      : 'Running on localhost — save the new Passkey in this Chrome browser profile (or use the HTTPS tunnel URL for iPhone Face ID QR creation).'}
                  </div>
                )}
              </div>
            )}

            <form
              onSubmit={handleProvisionIWallet}
              style={{ display: 'flex', flexDirection: 'column', gap: 13 }}
            >
              {/* 1. Single Unified Person-Like Name (Call Name + .iwallet.sui SuiNS Handle) */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <label style={{ fontSize: 11.5, fontWeight: 700, color: '#fed7aa' }}>
                    1. Unique Name for Your Agent &amp; iWallet
                  </label>
                  {authSession.iwalletSuinsName && (
                    <span style={{ fontSize: 10.5, fontFamily: 'monospace', color: '#34d399', fontWeight: 600 }}>
                      Current: {authSession.iwalletSuinsName}
                    </span>
                  )}
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    background: 'rgba(255, 255, 255, 0.06)',
                    border: '1px solid rgba(255, 165, 90, 0.4)',
                    borderRadius: 12,
                    padding: '4px 12px 4px 14px',
                  }}
                >
                  <input
                    type="text"
                    required
                    autoFocus
                    disabled={onboardingBusy}
                    value={agentCallNameInput}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAgentCallNameInput(v);
                      if (!agentPronunciationInput || agentPronunciationInput === agentCallNameInput) {
                        setAgentPronunciationInput(v);
                      }
                    }}
                    placeholder="e.g. Chinedu, Zuri, Kairo (min 3 chars)"
                    style={{
                      flex: 1,
                      background: 'transparent',
                      border: 'none',
                      padding: '8px 0',
                      color: '#fff7ed',
                      fontSize: 13.5,
                      outline: 'none',
                    }}
                  />
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 700,
                      color: '#ffb366',
                      fontFamily: 'monospace',
                      paddingLeft: 8,
                    }}
                  >
                    .{SUINS_PARENT_DOMAIN}
                  </span>
                </div>
                {agentCallNameInput.trim() && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        justifyContent: 'space-between',
                        gap: 6,
                        background: 'rgba(16, 185, 129, 0.08)',
                        border: '1px solid rgba(52, 211, 153, 0.25)',
                        borderRadius: 10,
                        padding: '7px 10px',
                        fontSize: 11.5,
                      }}
                    >
                      <span style={{ color: '#d1fae5' }}>
                        Call her: <strong>{agentCallNameInput.trim()}</strong>
                      </span>
                      <span style={{ color: '#34d399', fontFamily: 'monospace', fontWeight: 700 }}>
                        Pay handle:{' '}
                        {deriveUnifiedSuiNSLabel(agentCallNameInput) || 'name'}.{SUINS_PARENT_DOMAIN}
                      </span>
                    </div>
                    {authSession.iwalletSuinsName &&
                      deriveUnifiedSuiNSLabel(agentCallNameInput) ===
                        deriveUnifiedSuiNSLabel(authSession.iwalletSuinsName) && (
                        <div style={{ fontSize: 11, color: '#a7f3d0', fontWeight: 600 }}>
                          ✓ Keeping current handle ({authSession.iwalletSuinsName}). Edit name above to rename on-chain.
                        </div>
                      )}
                    {nameAvailability.status === 'checking' && (
                      <div style={{ fontSize: 11, color: '#fcd34d' }}>
                        Checking live Sui Testnet SuiNS &amp; registry availability...
                      </div>
                    )}
                    {nameAvailability.status === 'available' &&
                      nameAvailability.checkedLabel === deriveUnifiedSuiNSLabel(agentCallNameInput) && (
                        <div style={{ fontSize: 11, color: '#6ee7b7', fontWeight: 600 }}>
                          ✓ {nameAvailability.checkedLabel}.{SUINS_PARENT_DOMAIN} is available
                          {nameAvailability.verifiedOnChain ? ' (verified on Sui Testnet)' : ''}
                        </div>
                      )}
                    {nameAvailability.status === 'taken' &&
                      nameAvailability.checkedLabel === deriveUnifiedSuiNSLabel(agentCallNameInput) && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 11, color: '#fda4af', fontWeight: 600 }}>
                          <span>✕ {nameAvailability.reason}</span>
                          {nameAvailability.suinsExplorerUrl && (
                            <a
                              href={nameAvailability.suinsExplorerUrl}
                              target="_blank"
                              rel="noreferrer"
                              style={{ color: '#93c5fd', textDecoration: 'underline', fontWeight: 600 }}
                            >
                              Verify on Suiscan ↗
                            </a>
                          )}
                        </div>
                      )}
                  </div>
                )}
              </div>

              {/* 2. How It Is Pronounced (Phonetic Input + Speak & Listen Helpers) */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label style={{ fontSize: 11.5, fontWeight: 700, color: '#fed7aa' }}>
                    2. How It Is Pronounced (Phonetic)
                  </label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      onClick={handleSpeakToSetPronunciation}
                      disabled={onboardingBusy || recordingPronunciation}
                      style={{
                        background: recordingPronunciation
                          ? 'rgba(239, 68, 68, 0.25)'
                          : 'rgba(255, 138, 43, 0.16)',
                        border: '1px solid rgba(255, 165, 90, 0.4)',
                        color: '#fed7aa',
                        borderRadius: 8,
                        padding: '3px 8px',
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                      title="Speak into your microphone to set how you pronounce your agent's name"
                    >
                      {recordingPronunciation ? '🎙️ Listening...' : '🎙️ Speak It'}
                    </button>
                    <button
                      type="button"
                      onClick={handlePreviewPronunciation}
                      disabled={onboardingBusy}
                      style={{
                        background: 'rgba(16, 185, 129, 0.16)',
                        border: '1px solid rgba(52, 211, 153, 0.4)',
                        color: '#6ee7b7',
                        borderRadius: 8,
                        padding: '3px 8px',
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                      title="Hear how the voice engine pronounces your agent's name"
                    >
                      🔊 Hear Pronunciation
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  required
                  disabled={onboardingBusy}
                  value={agentPronunciationInput}
                  onChange={(e) => setAgentPronunciationInput(e.target.value)}
                  placeholder="Phonetic spelling, e.g. Kai-roh, Zoo-ree, Nai-lah"
                  style={{
                    background: 'rgba(255, 255, 255, 0.06)',
                    border: '1px solid rgba(255, 165, 90, 0.4)',
                    borderRadius: 12,
                    padding: '10px 14px',
                    color: '#fff7ed',
                    fontSize: 13.5,
                    outline: 'none',
                  }}
                />
                {(recordingPronunciation || aiState === 'speaking') && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: '8px 0 4px',
                    }}
                  >
                    <VoiceBarcodeWave
                      mode={recordingPronunciation ? 'listening' : 'speaking'}
                      width={180}
                      height={54}
                      compact
                    />
                  </div>
                )}
                <div style={{ fontSize: 11, color: 'rgba(255, 247, 237, 0.62)', lineHeight: 1.4 }}>
                  {!authSession.iwalletSuinsName ? (
                    <>
                      Call her <strong>&ldquo;{agentCallNameInput.trim() || 'your name'}&rdquo;</strong>{' '}
                      (pronounced <strong>&ldquo;{agentPronunciationInput.trim() || agentCallNameInput.trim() || 'your name'}&rdquo;</strong>)
                      and receive funds at{' '}
                      <code>
                        {(deriveUnifiedSuiNSLabel(agentCallNameInput) || 'name')}.{SUINS_PARENT_DOMAIN}
                      </code>.
                    </>
                  ) : deriveUnifiedSuiNSLabel(agentCallNameInput) &&
                    deriveUnifiedSuiNSLabel(agentCallNameInput) !==
                      deriveUnifiedSuiNSLabel(authSession.iwalletSuinsName) ? (
                    <>
                      Passkey-authenticated swap from{' '}
                      <code>{authSession.iwalletSuinsName}</code> to{' '}
                      <code>
                        {deriveUnifiedSuiNSLabel(agentCallNameInput)}.{SUINS_PARENT_DOMAIN}
                      </code>
                      . Your existing <code>IIdentityV2</code> vault &amp; assets remain untouched.
                    </>
                  ) : (
                    <>
                      When you say <strong>&ldquo;{agentPronunciationInput.trim() || authSession.agentCallName || 'your agent name'}&rdquo;</strong> in voice mode,{' '}
                      <strong>{authSession.agentCallName || deriveUnifiedSuiNSLabel(authSession.iwalletSuinsName)}</strong> will recognize you are calling her.
                    </>
                  )}
                </div>
              </div>

              {onboardingError && (
                <div style={{ fontSize: 12, color: '#fda4af' }}>{onboardingError}</div>
              )}

              {(() => {
                const currentLabel = authSession.iwalletSuinsName
                  ? deriveUnifiedSuiNSLabel(authSession.iwalletSuinsName)
                  : '';
                const typedLabel = deriveUnifiedSuiNSLabel(agentCallNameInput);
                const isRenameFlow = Boolean(
                  authSession.iwalletIdentityId &&
                    currentLabel &&
                    typedLabel &&
                    typedLabel !== currentLabel
                );
                const isBlockedByCheck =
                  nameAvailability.status === 'taken' || nameAvailability.status === 'checking';
                return (
                  <button
                    type="submit"
                    disabled={onboardingBusy || isBlockedByCheck}
                    style={{
                      background: isBlockedByCheck
                        ? 'rgba(255, 255, 255, 0.12)'
                        : 'linear-gradient(135deg, #ff9429 0%, #e04f00 100%)',
                      border: isBlockedByCheck
                        ? '1px solid rgba(253, 164, 175, 0.35)'
                        : '1px solid rgba(255, 214, 165, 0.55)',
                      color: '#fff7ed',
                      borderRadius: 12,
                      padding: '12px 18px',
                      fontSize: 13.5,
                      fontWeight: 700,
                      cursor: onboardingBusy
                        ? 'wait'
                        : isBlockedByCheck
                          ? 'not-allowed'
                          : 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 10,
                    }}
                  >
                    {onboardingBusy ? (
                      <>
                        <span
                          style={{
                            width: 15,
                            height: 15,
                            borderRadius: '50%',
                            border: '2px solid rgba(255,255,255,0.28)',
                            borderTopColor: '#fff',
                            display: 'inline-block',
                            animation: 'spin 0.8s linear infinite',
                          }}
                        />
                        <span>
                          {onboardingStep ||
                            `Provisioning "${agentCallNameInput.trim() || 'Agent'}"...`}
                        </span>
                      </>
                    ) : (
                      <span>
                        {!authSession.iwalletSuinsName
                          ? hasVerifiedPasskey
                            ? `Create ${agentCallNameInput.trim() || 'Agent'} & .${SUINS_PARENT_DOMAIN}`
                            : 'Create Passkey & Claim Name'
                          : isRenameFlow
                            ? `Authenticate Passkey & Rename to .${SUINS_PARENT_DOMAIN}`
                            : 'Save Pronunciation'}
                      </span>
                    )}
                  </button>
                );
              })()}

              {authSession.iwalletIdentityId && authSession.iwalletSuinsName && (
                <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 2 }}>
                  <button
                    type="button"
                    disabled={onboardingBusy}
                    onClick={openDeleteAgentModal}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: 'rgba(253, 164, 175, 0.85)',
                      fontSize: 11.2,
                      textDecoration: 'underline',
                      cursor: onboardingBusy ? 'wait' : 'pointer',
                      padding: '2px 6px',
                    }}
                  >
                    Delete This Agent &amp; Create Another...
                  </button>
                </div>
              )}

              {!hasVerifiedPasskey && (
                <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 2 }}>
                  <button
                    type="button"
                    disabled={onboardingBusy}
                    onClick={handleRecoverExistingPasskey}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: 'rgba(254, 215, 170, 0.78)',
                      fontSize: 11.2,
                      textDecoration: 'underline',
                      cursor: onboardingBusy ? 'wait' : 'pointer',
                      padding: '2px 6px',
                    }}
                    title="Only if you already created a Passkey on this exact website/domain earlier"
                  >
                    Already created a Passkey on this domain? Recover existing Passkey
                  </button>
                </div>
              )}
            </form>
          </div>
        </div>
      )}

      {/* ACCOUNT DETAILS MODAL (Google Auth + Non-Custodial Passkey Owner + On-Chain IIdentityV2) */}
      {accountModalOpen && authSession && Boolean(authSession.iwalletIdentityId) && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(4, 2, 0, 0.86)',
            zIndex: 80,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 18,
          }}
          onClick={() => setAccountModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 580,
              maxHeight: '90vh',
              overflowY: 'auto',
              background:
                'linear-gradient(180deg, rgba(22, 11, 5, 0.97) 0%, rgba(9, 4, 2, 0.99) 100%)',
              border: '1px solid rgba(255, 138, 43, 0.42)',
              borderRadius: 24,
              padding: 24,
              boxShadow: '0 28px 80px rgba(0, 0, 0, 0.85)',
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
              color: '#fff7ed',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                {authSession.googlePicture && (
                  <img
                    src={authSession.googlePicture}
                    alt=""
                    referrerPolicy="no-referrer"
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: '50%',
                      border: '1px solid rgba(52, 211, 153, 0.45)',
                    }}
                  />
                )}
                <div>
                  <div style={{ fontSize: 17, fontWeight: 700 }}>
                    {authSession.googleName || authSession.gmail}
                  </div>
                  <div style={{ fontSize: 12, color: 'rgba(255, 247, 237, 0.68)', marginTop: 3 }}>
                    Google OAuth • Passkey Non-Custodial Owner • Groth16 Agent <code>IIdentityV2</code>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAccountModalOpen(false)}
                style={{
                  background: 'rgba(255,255,255,0.07)',
                  border: '1px solid rgba(255,255,255,0.15)',
                  color: '#fff7ed',
                  width: 30,
                  height: 30,
                  borderRadius: 999,
                  cursor: 'pointer',
                  fontSize: 13,
                  flexShrink: 0,
                }}
              >
                ✕
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div
                style={{
                  background: 'rgba(16, 185, 129, 0.09)',
                  border: '1px solid rgba(52, 211, 153, 0.35)',
                  borderRadius: 14,
                  padding: '12px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 9,
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ color: '#a7f3d0', fontWeight: 600 }}>Google Account:</span>
                  <span style={{ fontFamily: 'monospace', color: '#fff7ed', fontWeight: 700 }}>
                    {authSession.gmail}
                  </span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span style={{ color: '#a7f3d0', fontWeight: 600 }}>Verification Status:</span>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 999,
                      background: 'rgba(16, 185, 129, 0.2)',
                      border: '1px solid rgba(52, 211, 153, 0.45)',
                      color: '#6ee7b7',
                      fontFamily: 'monospace',
                    }}
                  >
                    ✓ On-Chain Verified (::prototype::IIdentityV2)
                  </span>
                </div>

                {verifiedPasskeyOwner && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ color: '#a7f3d0', fontWeight: 600 }}>
                      Passkey Owner (<code>IIdentityV2.owner</code>):
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <a
                        href={`https://suiscan.xyz/testnet/account/${verifiedPasskeyOwner}`}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: '#6ee7b7', fontFamily: 'monospace', textDecoration: 'underline' }}
                        title={verifiedPasskeyOwner}
                      >
                        {shortAddr(verifiedPasskeyOwner)} ↗
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(verifiedPasskeyOwner);
                          setCopiedReceiptField(verifiedPasskeyOwner);
                          setTimeout(() => setCopiedReceiptField(''), 1500);
                        }}
                        style={{
                          background: 'rgba(255,255,255,0.1)',
                          border: '1px solid rgba(255,255,255,0.2)',
                          color: '#fff7ed',
                          borderRadius: 6,
                          padding: '2px 7px',
                          fontSize: 10,
                          cursor: 'pointer',
                        }}
                      >
                        {copiedReceiptField === verifiedPasskeyOwner ? '✓' : 'Copy'}
                      </button>
                    </div>
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span style={{ color: '#fed7aa', fontWeight: 600 }}>
                    Agent iWallet (IIdentityV2):
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <a
                      href={`https://suiscan.xyz/testnet/object/${verifiedIdentityId || authSession.iwalletIdentityId}`}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: '#ffb366', fontFamily: 'monospace', textDecoration: 'underline' }}
                      title={verifiedIdentityId || authSession.iwalletIdentityId || ''}
                    >
                      {shortAddr(verifiedIdentityId || authSession.iwalletIdentityId || '')} ↗
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        const idVal = verifiedIdentityId || authSession.iwalletIdentityId || '';
                        navigator.clipboard.writeText(idVal);
                        setCopiedReceiptField(idVal);
                        setTimeout(() => setCopiedReceiptField(''), 1500);
                      }}
                      style={{
                        background: 'rgba(255,255,255,0.1)',
                        border: '1px solid rgba(255,255,255,0.2)',
                        color: '#fff7ed',
                        borderRadius: 6,
                        padding: '2px 7px',
                        fontSize: 10,
                        cursor: 'pointer',
                      }}
                    >
                      {copiedReceiptField === (verifiedIdentityId || authSession.iwalletIdentityId)
                        ? '✓'
                        : 'Copy'}
                    </button>
                  </div>
                </div>

                {(onChainIWallet?.agentName || authSession.iwalletAgentName) && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ color: '#a7f3d0', fontWeight: 600 }}>On-Chain Agent ID Name:</span>
                    <span style={{ fontFamily: 'monospace', color: '#e2e8f0' }}>
                      {onChainIWallet?.agentName || authSession.iwalletAgentName}
                    </span>
                  </div>
                )}

                {(onChainIWallet?.identityHashHex || authSession.iwalletIdentityHashHex) && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ color: '#a7f3d0', fontWeight: 600 }}>On-Chain Poseidon Hash:</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontFamily: 'monospace', color: '#cbd5e1', fontSize: 11 }}>
                        {shortAddr(
                          onChainIWallet?.identityHashHex || authSession.iwalletIdentityHashHex || ''
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const hVal =
                            onChainIWallet?.identityHashHex || authSession.iwalletIdentityHashHex || '';
                          navigator.clipboard.writeText(hVal);
                          setCopiedReceiptField(hVal);
                          setTimeout(() => setCopiedReceiptField(''), 1500);
                        }}
                        style={{
                          background: 'rgba(255,255,255,0.1)',
                          border: '1px solid rgba(255,255,255,0.2)',
                          color: '#fff7ed',
                          borderRadius: 6,
                          padding: '2px 7px',
                          fontSize: 10,
                          cursor: 'pointer',
                        }}
                      >
                        {copiedReceiptField ===
                        (onChainIWallet?.identityHashHex || authSession.iwalletIdentityHashHex)
                          ? '✓'
                          : 'Copy'}
                      </button>
                    </div>
                  </div>
                )}

                {(onChainIWallet?.activePolicy || authSession.activePolicy) && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ color: '#a7f3d0', fontWeight: 600 }}>On-Chain Policy Cap:</span>
                    <span style={{ fontFamily: 'monospace', color: '#6ee7b7', fontWeight: 700 }}>
                      {(
                        onChainIWallet?.activePolicy?.budgetCapSui ??
                        authSession.activePolicy?.budgetCapSui ??
                        0
                      ).toFixed(2)}{' '}
                      SUI
                    </span>
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span style={{ color: '#a7f3d0', fontWeight: 600 }}>Agent &amp; iWallet SuiNS:</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontFamily: 'monospace', color: '#34d399', fontWeight: 700 }}>
                      {authSession.iwalletSuinsName || 'Unclaimed'}
                    </span>
                    {authSession.iwalletSuinsName && (
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(authSession.iwalletSuinsName!);
                          setCopiedReceiptField(authSession.iwalletSuinsName!);
                          setTimeout(() => setCopiedReceiptField(''), 1500);
                        }}
                        style={{
                          background: 'rgba(255,255,255,0.1)',
                          border: '1px solid rgba(255,255,255,0.2)',
                          color: '#fff7ed',
                          borderRadius: 6,
                          padding: '2px 7px',
                          fontSize: 10,
                          cursor: 'pointer',
                        }}
                      >
                        {copiedReceiptField === authSession.iwalletSuinsName ? '✓' : 'Copy'}
                      </button>
                    )}
                  </div>
                </div>

                {authSession.gasStationTxDigest && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ color: '#a7f3d0', fontWeight: 600 }}>Provisioning Tx:</span>
                    <a
                      href={`https://suiscan.xyz/testnet/tx/${authSession.gasStationTxDigest}`}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: '#6ee7b7', fontFamily: 'monospace', textDecoration: 'underline' }}
                    >
                      {shortAddr(authSession.gasStationTxDigest)} ↗
                    </a>
                  </div>
                )}

                <div
                  style={{
                    borderTop: '1px solid rgba(52, 211, 153, 0.25)',
                    paddingTop: 8,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  <span style={{ color: '#fed7aa', fontWeight: 600 }}>
                    Unified Name &amp; Pronunciation:
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontFamily: 'monospace', color: '#34d399', fontWeight: 700 }}>
                      {authSession.agentCallName || 'Not set'}
                      {authSession.agentPronunciation &&
                      authSession.agentPronunciation !== authSession.agentCallName
                        ? ` (${authSession.agentPronunciation})`
                        : ''}
                    </span>
                    {authSession.agentCallName && (
                      <button
                        type="button"
                        onClick={handlePreviewPronunciation}
                        style={{
                          background: 'rgba(16, 185, 129, 0.16)',
                          border: '1px solid rgba(52, 211, 153, 0.35)',
                          color: '#6ee7b7',
                          borderRadius: 6,
                          padding: '2px 7px',
                          fontSize: 10,
                          cursor: 'pointer',
                        }}
                        title="Hear your agent pronounce its name"
                      >
                        🔊 Hear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setOnboardingError(null);
                        setRenamePasskeyChallenge(null);
                        setAgentCallNameInput(authSession.agentCallName || '');
                        setAgentPronunciationInput(
                          authSession.agentPronunciation || authSession.agentCallName || ''
                        );
                        setAccountModalOpen(false);
                        setEditingAgentVoiceModal(true);
                      }}
                      style={{
                        background: 'rgba(255,255,255,0.1)',
                        border: '1px solid rgba(255,255,255,0.2)',
                        color: '#fff7ed',
                        borderRadius: 6,
                        padding: '2px 7px',
                        fontSize: 10,
                        cursor: 'pointer',
                      }}
                    >
                      Rename / Edit
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ color: '#fed7aa', fontWeight: 600 }}>On-Chain Balance:</span>
                  <span style={{ fontFamily: 'monospace', color: '#fff7ed', fontWeight: 700 }}>
                    {activeAgentSui}
                  </span>
                </div>
              </div>

              {/* Per-User Gemini Live Voice, Masculine/Feminine Timbre, Diction & Persona */}
              <div
                style={{
                  background: 'rgba(28, 18, 13, 0.72)',
                  border: '1px solid rgba(255, 186, 120, 0.26)',
                  borderRadius: 14,
                  padding: '12px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#fed7aa' }}>
                    Gemini Voice, Diction &amp; Persona
                  </span>
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 999,
                      background: 'rgba(52, 211, 153, 0.14)',
                      border: '1px solid rgba(52, 211, 153, 0.32)',
                      color: '#6ee7b7',
                      textTransform: 'capitalize',
                    }}
                  >
                    {voicePersona.voiceName} • {voicePersona.gender}
                  </span>
                </div>

                {/* Masculine / Feminine Timbre Switch */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: 6,
                    background: 'rgba(12, 8, 6, 0.55)',
                    padding: 4,
                    borderRadius: 10,
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                  }}
                >
                  {(['feminine', 'masculine'] as const).map((g) => {
                    const selected = voicePersona.gender === g;
                    return (
                      <button
                        key={g}
                        type="button"
                        onClick={() => {
                          setVoicePersona((prev) => {
                            const currentEntry = VOICE_OPTIONS_CATALOG.find(
                              (v) => v.voiceName === prev.voiceName
                            );
                            const nextVoice =
                              currentEntry && currentEntry.gender === g
                                ? prev.voiceName
                                : g === 'masculine'
                                  ? 'Charon'
                                  : 'Aoede';
                            return { ...prev, gender: g, voiceName: nextVoice };
                          });
                          setVoicePersonaStatus(null);
                        }}
                        style={{
                          padding: '6px 10px',
                          borderRadius: 7,
                          border: selected
                            ? '1px solid rgba(255, 196, 138, 0.45)'
                            : '1px solid transparent',
                          background: selected
                            ? 'linear-gradient(135deg, rgba(255, 148, 41, 0.28), rgba(180, 72, 12, 0.28))'
                            : 'transparent',
                          color: selected ? '#fff7ed' : 'rgba(254, 215, 170, 0.68)',
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                          textTransform: 'capitalize',
                        }}
                      >
                        {g === 'masculine' ? '♂ Masculine Voices' : '♀ Feminine Voices'}
                      </button>
                    );
                  })}
                </div>

                {/* 4 Prebuilt Voices for Selected Timbre */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  {VOICE_OPTIONS_CATALOG.filter((v) => v.gender === voicePersona.gender).map((opt) => {
                    const active = voicePersona.voiceName === opt.voiceName;
                    return (
                      <button
                        key={opt.voiceName}
                        type="button"
                        onClick={() => {
                          setVoicePersona((prev) => ({
                            ...prev,
                            gender: opt.gender,
                            voiceName: opt.voiceName,
                          }));
                          setVoicePersonaStatus(null);
                        }}
                        style={{
                          textAlign: 'left',
                          padding: '7px 9px',
                          borderRadius: 9,
                          background: active
                            ? 'rgba(56, 36, 24, 0.92)'
                            : 'rgba(15, 11, 9, 0.55)',
                          border: active
                            ? '1px solid rgba(52, 211, 153, 0.52)'
                            : '1px solid rgba(255, 255, 255, 0.1)',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 2,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            fontSize: 11,
                            fontWeight: 700,
                            color: active ? '#fff7ed' : '#fed7aa',
                          }}
                        >
                          <span>{opt.label}</span>
                          {active && <span style={{ color: '#34d399', fontSize: 10 }}>✓</span>}
                        </div>
                        <span style={{ fontSize: 10, color: 'rgba(254, 215, 170, 0.68)' }}>
                          {opt.tagline}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Diction Style & English Accent */}
                <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 8 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <label style={{ fontSize: 10, fontWeight: 600, color: '#fed7aa' }}>
                      Diction &amp; Delivery
                    </label>
                    <select
                      value={voicePersona.diction}
                      onChange={(e) => {
                        setVoicePersona((prev) => ({
                          ...prev,
                          diction: e.target.value as DictionStyleChoice,
                        }));
                        setVoicePersonaStatus(null);
                      }}
                      style={{
                        background: 'rgba(12, 8, 6, 0.85)',
                        border: '1px solid rgba(255, 214, 165, 0.24)',
                        borderRadius: 8,
                        padding: '6px 8px',
                        color: '#fff7ed',
                        fontSize: 11,
                        outline: 'none',
                      }}
                    >
                      {DICTION_OPTIONS_CATALOG.map((d) => (
                        <option key={d.id} value={d.id} style={{ background: '#18110d', color: '#fff7ed' }}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <label style={{ fontSize: 10, fontWeight: 600, color: '#fed7aa' }}>
                      English Accent
                    </label>
                    <select
                      value={voicePersona.accentLocale}
                      onChange={(e) => {
                        setVoicePersona((prev) => ({
                          ...prev,
                          accentLocale: e.target.value as AccentLocaleChoice,
                        }));
                        setVoicePersonaStatus(null);
                      }}
                      style={{
                        background: 'rgba(12, 8, 6, 0.85)',
                        border: '1px solid rgba(255, 214, 165, 0.24)',
                        borderRadius: 8,
                        padding: '6px 8px',
                        color: '#fff7ed',
                        fontSize: 11,
                        outline: 'none',
                      }}
                    >
                      {ACCENT_OPTIONS_CATALOG.map((a) => (
                        <option key={a.id} value={a.id} style={{ background: '#18110d', color: '#fff7ed' }}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Custom Per-User Persona Instruction */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <label style={{ fontSize: 10, fontWeight: 600, color: '#fed7aa' }}>
                    Custom Persona &amp; Tone (Optional)
                  </label>
                  <input
                    type="text"
                    maxLength={320}
                    value={voicePersona.customPersona}
                    onChange={(e) => {
                      setVoicePersona((prev) => ({ ...prev, customPersona: e.target.value }));
                      setVoicePersonaStatus(null);
                    }}
                    placeholder="e.g. Address me as Chief, speak with crisp private-banker diction"
                    style={{
                      background: 'rgba(12, 8, 6, 0.78)',
                      border: '1px solid rgba(255, 214, 165, 0.22)',
                      borderRadius: 8,
                      padding: '6px 9px',
                      color: '#fff7ed',
                      fontSize: 11,
                      outline: 'none',
                    }}
                  />
                </div>

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    flexWrap: 'wrap',
                    marginTop: 2,
                  }}
                >
                  <span style={{ fontSize: 10, color: 'rgba(254, 215, 170, 0.68)', flex: 1, minWidth: 150 }}>
                    {voicePersonaStatus ||
                      'Or say hands-free: "Switch to a masculine executive voice"'}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      disabled={savingVoicePersona}
                      onClick={() => void handleSaveVoicePersona(false)}
                      style={{
                        borderRadius: 999,
                        padding: '5px 11px',
                        fontSize: 11,
                        fontWeight: 600,
                        background: 'rgba(255, 255, 255, 0.06)',
                        border: '1px solid rgba(255, 255, 255, 0.16)',
                        color: '#fed7aa',
                        cursor: savingVoicePersona ? 'wait' : 'pointer',
                      }}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      disabled={savingVoicePersona}
                      onClick={() => void handleSaveVoicePersona(true)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        borderRadius: 999,
                        padding: '5px 13px',
                        fontSize: 11,
                        fontWeight: 600,
                        background: 'rgba(56, 36, 24, 0.92)',
                        border: '1px solid rgba(255, 214, 165, 0.32)',
                        color: '#fed7aa',
                        cursor: savingVoicePersona ? 'wait' : 'pointer',
                      }}
                    >
                      <span style={{ color: '#34d399', fontWeight: 700 }}>✓</span>
                      <span>{savingVoicePersona ? 'Saving…' : 'Save & Hear Live'}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* All Vault Balances (SUI, USDC, & Custom Tokens) */}
              <div
                style={{
                  background: 'rgba(15, 23, 42, 0.56)',
                  border: '1px solid rgba(56, 189, 248, 0.28)',
                  borderRadius: 14,
                  padding: '12px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#bae6fd' }}>
                    All Vault Balances ({allProfileBalances.length})
                  </span>
                  <button
                    type="button"
                    disabled={profileHoldingsLoading}
                    onClick={() => void refreshProfileVaultData()}
                    style={{
                      background: 'rgba(56, 189, 248, 0.14)',
                      border: '1px solid rgba(56, 189, 248, 0.35)',
                      color: '#7dd3fc',
                      borderRadius: 7,
                      padding: '3px 9px',
                      fontSize: 10.5,
                      fontWeight: 600,
                      cursor: profileHoldingsLoading ? 'wait' : 'pointer',
                    }}
                  >
                    {profileHoldingsLoading ? 'Refreshing...' : '↻ Refresh'}
                  </button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {allProfileBalances.map((bal) => {
                    const hasIncoming = (() => {
                      try {
                        return BigInt(bal.receivingRaw || '0') > 0n;
                      } catch {
                        return false;
                      }
                    })();
                    const k = normalizeCoinTypeKey(bal.coinType);
                    const isRowSui = k === normalizeCoinTypeKey(PROFILE_SUI_COIN_TYPE);
                    const isRowSelected = k === normalizeCoinTypeKey(selectedPolicyCoin?.coinType);
                    const rowCoinPolicy = isRowSui ? null : coinPolicyByKey.get(k);
                    const rowCapText = isRowSui
                      ? `Cap: ${formatBudgetCoinNum(Number(activePolicyInfo?.budgetCapSui ?? 0.5))} SUI`
                      : rowCoinPolicy
                      ? `Cap: ${formatBudgetCoinNum(rowCoinPolicy.budgetCapHuman)} ${bal.symbol}`
                      : 'Default cap';
                    return (
                      <button
                        key={bal.coinType}
                        type="button"
                        onClick={() => handleSelectPolicyCoin(bal.coinType)}
                        title={`Select ${bal.symbol} to calibrate spending limit`}
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                          background: isRowSelected
                            ? 'rgba(255, 148, 41, 0.12)'
                            : 'rgba(0, 0, 0, 0.28)',
                          border: isRowSelected
                            ? '1px solid rgba(255, 148, 41, 0.65)'
                            : '1px solid rgba(255, 255, 255, 0.08)',
                          borderRadius: 10,
                          padding: '8px 11px',
                          fontSize: 12,
                          cursor: 'pointer',
                          transition: 'border-color 0.15s ease, background 0.15s ease',
                        }}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontWeight: 700, color: '#fff7ed' }}>{bal.symbol}</span>
                            <span style={{ fontSize: 10.5, color: '#94a3b8' }}>{bal.name}</span>
                            <span
                              style={{
                                fontSize: 9.5,
                                fontFamily: 'monospace',
                                fontWeight: 700,
                                padding: '1px 6px',
                                borderRadius: 999,
                                background:
                                  isRowSui || rowCoinPolicy
                                    ? 'rgba(16, 185, 129, 0.15)'
                                    : 'rgba(148, 163, 184, 0.12)',
                                border:
                                  isRowSui || rowCoinPolicy
                                    ? '1px solid rgba(52, 211, 153, 0.35)'
                                    : '1px solid rgba(148, 163, 184, 0.24)',
                                color: isRowSui || rowCoinPolicy ? '#6ee7b7' : '#94a3b8',
                              }}
                            >
                              {rowCapText}
                            </span>
                            {hasIncoming && (
                              <span
                                style={{
                                  fontSize: 9.5,
                                  fontWeight: 700,
                                  padding: '1px 6px',
                                  borderRadius: 999,
                                  background: 'rgba(245, 158, 11, 0.18)',
                                  border: '1px solid rgba(251, 191, 36, 0.38)',
                                  color: '#fcd34d',
                                }}
                              >
                                Pending Incoming
                              </span>
                            )}
                          </div>
                          <span style={{ fontSize: 10, fontFamily: 'monospace', color: '#64748b' }}>
                            {shortAddr(bal.coinType)}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontFamily: 'monospace', fontWeight: 700, color: '#6ee7b7', fontSize: 12.5 }}>
                            {bal.formattedBalance}
                          </span>
                          <span
                            style={{
                              fontSize: 10,
                              color: isRowSelected ? '#fdba74' : '#64748b',
                              fontWeight: 700,
                            }}
                          >
                            {isRowSelected ? '●' : '›'}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Calibrated Vertical Volume-Style Spending Budget Calibration (Passkey Signed) */}
              <div
                style={{
                  background:
                    'linear-gradient(180deg, rgba(255, 138, 43, 0.09) 0%, rgba(16, 185, 129, 0.06) 100%)',
                  border: '1px solid rgba(255, 148, 41, 0.36)',
                  borderRadius: 14,
                  padding: '12px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: '#fed7aa' }}>
                      Spending Budget Calibration (Passkey)
                    </span>
                  </div>
                  <span
                    style={{
                      fontSize: 10,
                      fontFamily: 'monospace',
                      padding: '2px 8px',
                      borderRadius: 999,
                      background: isPolicyExpired
                        ? 'rgba(244, 63, 94, 0.18)'
                        : hasSelectedCoinDedicatedPolicy
                        ? 'rgba(16, 185, 129, 0.16)'
                        : 'rgba(56, 189, 248, 0.16)',
                      border: isPolicyExpired
                        ? '1px solid rgba(244, 63, 94, 0.4)'
                        : hasSelectedCoinDedicatedPolicy
                        ? '1px solid rgba(52, 211, 153, 0.35)'
                        : '1px solid rgba(56, 189, 248, 0.35)',
                      color: isPolicyExpired
                        ? '#fda4af'
                        : hasSelectedCoinDedicatedPolicy
                        ? '#6ee7b7'
                        : '#7dd3fc',
                    }}
                  >
                    {isPolicyExpired
                      ? `${selectedPolicyCoin?.symbol || 'Coin'} Policy Expired`
                      : hasSelectedCoinDedicatedPolicy
                      ? `Remaining: ${formatBudgetCoinNum(currentPolicyRemainingSui)} ${selectedPolicyCoin?.symbol || 'SUI'}`
                      : `Default Fallback Active`}
                  </span>
                </div>

                {/* Sleek Pill Selector for Choosing Coin Limit */}
                {(() => {
                  const pillCoins = selectablePolicyCoins.filter(
                    (c, idx) =>
                      idx < 4 ||
                      c.hasHolding ||
                      c.hasDedicatedPolicy ||
                      normalizeCoinTypeKey(c.coinType) === normalizeCoinTypeKey(selectedPolicyCoin?.coinType)
                  );
                  const pillKeys = new Set(pillCoins.map((c) => normalizeCoinTypeKey(c.coinType)));
                  const extraCoins = selectablePolicyCoins.filter(
                    (c) => !pillKeys.has(normalizeCoinTypeKey(c.coinType))
                  );
                  return (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: 6,
                        padding: '6px',
                        borderRadius: 11,
                        background: 'rgba(0, 0, 0, 0.28)',
                        border: '1px solid rgba(255, 255, 255, 0.08)',
                      }}
                    >
                      {pillCoins.map((coin) => {
                        const isActive =
                          normalizeCoinTypeKey(coin.coinType) ===
                          normalizeCoinTypeKey(selectedPolicyCoin?.coinType);
                        return (
                          <button
                            key={`coin-pill-${coin.coinType}`}
                            type="button"
                            disabled={applyingPolicyBudget}
                            onClick={() => handleSelectPolicyCoin(coin.coinType)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              padding: '5px 11px',
                              borderRadius: 999,
                              fontSize: 11,
                              fontWeight: 700,
                              fontFamily: 'monospace',
                              cursor: applyingPolicyBudget ? 'wait' : 'pointer',
                              border: isActive
                                ? '1px solid rgba(255, 148, 41, 0.8)'
                                : coin.hasDedicatedPolicy
                                ? '1px solid rgba(52, 211, 153, 0.3)'
                                : '1px solid rgba(255, 255, 255, 0.12)',
                              background: isActive
                                ? 'linear-gradient(135deg, rgba(255, 148, 41, 0.28) 0%, rgba(16, 185, 129, 0.22) 100%)'
                                : 'rgba(255, 255, 255, 0.05)',
                              color: isActive ? '#fff7ed' : '#cbd5e1',
                              boxShadow: isActive ? '0 0 12px rgba(255, 148, 41, 0.22)' : 'none',
                              transition: 'all 0.15s ease',
                            }}
                          >
                            <span
                              style={{
                                width: 6,
                                height: 6,
                                borderRadius: '50%',
                                background: isActive
                                  ? '#fb923c'
                                  : coin.hasDedicatedPolicy
                                  ? '#34d399'
                                  : '#64748b',
                              }}
                            />
                            <span>{coin.symbol}</span>
                          </button>
                        );
                      })}
                      {extraCoins.length > 0 && (
                        <select
                          aria-label="Select another coin to set spending limit"
                          value=""
                          disabled={applyingPolicyBudget}
                          onChange={(e) => {
                            if (e.target.value) handleSelectPolicyCoin(e.target.value);
                          }}
                          style={{
                            padding: '5px 10px',
                            borderRadius: 999,
                            fontSize: 11,
                            fontWeight: 700,
                            fontFamily: 'monospace',
                            background: 'rgba(15, 23, 42, 0.9)',
                            border: '1px solid rgba(148, 163, 184, 0.28)',
                            color: '#cbd5e1',
                            cursor: 'pointer',
                            outline: 'none',
                          }}
                        >
                          <option value="">+ Token ▾</option>
                          {extraCoins.map((c) => (
                            <option key={`extra-${c.coinType}`} value={c.coinType}>
                              {c.symbol} — {c.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  );
                })()}

                <BudgetCalibrationFader
                  value={budgetDraftSui}
                  unitLabel={selectedPolicyCoin?.symbol || 'SUI'}
                  hasDedicatedPolicy={hasSelectedCoinDedicatedPolicy}
                  currentCapSui={currentPolicyCapSui}
                  amountSpentSui={currentPolicySpentSui}
                  remainingSui={currentPolicyRemainingSui}
                  vaultSuiBalance={selectedCoinVaultBalance}
                  isExpired={isPolicyExpired}
                  disabled={applyingPolicyBudget}
                  onChange={(nextVal) => {
                    setPolicyBudgetError(null);
                    setPolicyBudgetSuccess(null);
                    setBudgetDraftSui(nextVal);
                  }}
                />

                {policyBudgetError && (
                  <div
                    style={{
                      fontSize: 11.5,
                      color: '#fda4af',
                      background: 'rgba(244, 63, 94, 0.12)',
                      border: '1px solid rgba(244, 63, 94, 0.35)',
                      borderRadius: 9,
                      padding: '7px 10px',
                    }}
                  >
                    {policyBudgetError}
                  </div>
                )}

                {policyBudgetSuccess && (
                  <div
                    style={{
                      fontSize: 11.5,
                      color: '#6ee7b7',
                      background: 'rgba(16, 185, 129, 0.14)',
                      border: '1px solid rgba(52, 211, 153, 0.38)',
                      borderRadius: 9,
                      padding: '7px 10px',
                    }}
                  >
                    {policyBudgetSuccess}
                  </div>
                )}

                <button
                  type="button"
                  disabled={!canSubmitPolicyBudget}
                  onClick={() => void handleApplyPolicyBudget()}
                  style={{
                    width: '100%',
                    background: canSubmitPolicyBudget
                      ? 'linear-gradient(135deg, #ff9429 0%, #10b981 100%)'
                      : 'rgba(255, 255, 255, 0.08)',
                    border: 'none',
                    color: canSubmitPolicyBudget ? '#05060a' : '#94a3b8',
                    borderRadius: 11,
                    padding: '10px 14px',
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: applyingPolicyBudget
                      ? 'wait'
                      : canSubmitPolicyBudget
                      ? 'pointer'
                      : 'not-allowed',
                  }}
                >
                  {applyingPolicyBudget
                    ? 'Waiting for Passkey & Sui Testnet...'
                    : !authSession.passkeyPublicKey
                    ? 'Recover Passkey First to Update Budget'
                    : canSubmitPolicyBudget
                    ? `${hasSelectedCoinDedicatedPolicy ? 'Increase' : 'Set'} ${
                        selectedPolicyCoin?.symbol || 'SUI'
                      } Limit to ${formatBudgetCoinNum(
                        clampBudgetIncrease(
                          budgetDraftSui,
                          budgetCalibrationScale.floorSui,
                          budgetCalibrationScale.maxSui
                        )
                      )} ${selectedPolicyCoin?.symbol || 'SUI'} (Passkey Sign)`
                    : preparingPolicyBudget
                    ? 'Preparing Passkey Transaction...'
                    : `Slide the Calibration Bar Up to Increase ${selectedPolicyCoin?.symbol || 'SUI'} Limit`}
                </button>
              </div>

              {/* Device-Custodial Poseidon Secret, Encrypted Backup & SuiNS NFT Status */}
              <div
                style={{
                  background: localZkSecretStatus.hasLocalSecret
                    ? 'rgba(16, 185, 129, 0.08)'
                    : 'rgba(245, 158, 11, 0.09)',
                  border: localZkSecretStatus.hasLocalSecret
                    ? '1px solid rgba(52, 211, 153, 0.32)'
                    : '1px solid rgba(251, 191, 36, 0.38)',
                  borderRadius: 14,
                  padding: '12px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  fontSize: 11.5,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span style={{ color: '#fff7ed', fontWeight: 700 }}>
                    ZK Key Custody &amp; Autonomous MCP (Mysten Seal)
                  </span>
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 999,
                      background:
                        authSession.custodyMode === 'agent-seal' || localZkSecretStatus.hasLocalSecret
                          ? 'rgba(16, 185, 129, 0.2)'
                          : 'rgba(245, 158, 11, 0.2)',
                      color:
                        authSession.custodyMode === 'agent-seal' || localZkSecretStatus.hasLocalSecret
                          ? '#6ee7b7'
                          : '#fcd34d',
                    }}
                  >
                    {authSession.custodyMode === 'agent-seal'
                      ? 'Autonomous MCP (Seal ✓)'
                      : localZkSecretStatus.hasLocalSecret
                      ? 'Local Auto-Prove ✓'
                      : authSession.custodyMode === 'legacy-server'
                      ? 'Legacy Server Vault'
                      : 'Backup Import Needed'}
                  </span>
                </div>

                {(authSession.iwalletSuinsNftId || serverStatus?.iwalletSuinsNftId) && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ color: '#a7f3d0', fontWeight: 600 }}>SuiNS Subdomain NFT:</span>
                    <a
                      href={
                        authSession.suinsExplorerUrl ||
                        serverStatus?.iwalletSuinsExplorerUrl ||
                        `https://suiscan.xyz/testnet/object/${
                          authSession.iwalletSuinsNftId || serverStatus?.iwalletSuinsNftId
                        }`
                      }
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: '#6ee7b7', fontFamily: 'monospace', textDecoration: 'underline' }}
                    >
                      {shortAddr(
                        authSession.iwalletSuinsNftId || serverStatus?.iwalletSuinsNftId || ''
                      )}{' '}
                      ↗
                    </a>
                  </div>
                )}

                <div style={{ fontSize: 11, color: 'rgba(255, 247, 237, 0.72)', lineHeight: 1.4 }}>
                  {authSession.custodyMode === 'agent-seal' ? (
                    <>
                      Your Passkey strictly controls spending guardrails. Agent execution uses{' '}
                      <strong>Mysten Seal</strong> so MCP transfers &amp; trades settle autonomously under
                      the hood across every browser with zero extra approval popups.
                    </>
                  ) : (
                    <>
                      Delegate your Poseidon key once to <strong>Mysten Seal</strong> so MCP agents
                      execute autonomously inside your Passkey spending limits everywhere.
                    </>
                  )}
                </div>

                {authSession.custodyMode !== 'agent-seal' && localZkSecretStatus.hasLocalSecret && (
                  <button
                    type="button"
                    disabled={delegatingSeal}
                    onClick={() => void handleDelegateSecretToSeal()}
                    style={{
                      background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.26), rgba(56, 189, 248, 0.2))',
                      border: '1px solid rgba(52, 211, 153, 0.55)',
                      color: '#a7f3d0',
                      borderRadius: 9,
                      padding: '8px 11px',
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: delegatingSeal ? 'wait' : 'pointer',
                    }}
                  >
                    {delegatingSeal
                      ? 'Encrypting with Mysten Seal...'
                      : '⚡ Enable Autonomous MCP Proving (Mysten Seal)'}
                  </button>
                )}

                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input
                    type="password"
                    value={backupPassphrase}
                    onChange={(e) => setBackupPassphrase(e.target.value)}
                    placeholder="Backup passphrase (min 6 chars)"
                    style={{
                      flex: 1,
                      minWidth: 160,
                      background: 'rgba(0, 0, 0, 0.35)',
                      border: '1px solid rgba(255, 255, 255, 0.16)',
                      borderRadius: 8,
                      padding: '6px 10px',
                      color: '#fff7ed',
                      fontSize: 11.5,
                      outline: 'none',
                    }}
                  />
                  <button
                    type="button"
                    disabled={!localZkSecretStatus.hasLocalSecret}
                    onClick={handleExportZkBackup}
                    style={{
                      background: localZkSecretStatus.hasLocalSecret
                        ? 'rgba(56, 189, 248, 0.18)'
                        : 'rgba(255,255,255,0.05)',
                      border: '1px solid rgba(56, 189, 248, 0.4)',
                      color: localZkSecretStatus.hasLocalSecret ? '#7dd3fc' : '#64748b',
                      borderRadius: 8,
                      padding: '6px 10px',
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: localZkSecretStatus.hasLocalSecret ? 'pointer' : 'not-allowed',
                    }}
                  >
                    Export Backup
                  </button>
                  <label
                    style={{
                      background: 'rgba(16, 185, 129, 0.16)',
                      border: '1px solid rgba(52, 211, 153, 0.38)',
                      color: '#6ee7b7',
                      borderRadius: 8,
                      padding: '6px 10px',
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Import Backup
                    <input
                      type="file"
                      accept=".json"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleImportZkBackup(file);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>

                {(authSession.custodyMode === 'legacy-server' ||
                  (authSession.custodyMode !== 'agent-seal' && !localZkSecretStatus.hasLocalSecret)) && (
                  <button
                    type="button"
                    disabled={rotatingVault}
                    onClick={handleRotateToDeviceCustodialVault}
                    style={{
                      background: 'rgba(255, 138, 43, 0.18)',
                      border: '1px solid rgba(255, 138, 43, 0.45)',
                      color: '#fed7aa',
                      borderRadius: 9,
                      padding: '7px 11px',
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: rotatingVault ? 'wait' : 'pointer',
                    }}
                  >
                    {rotatingVault
                      ? 'Provisioning Fresh Device-Custodial Vault...'
                      : 'Rotate to Fresh Device-Custodial Vault'}
                  </button>
                )}

                {backupStatusMsg && (
                  <div
                    style={{
                      fontSize: 11,
                      color: backupStatusMsg.startsWith('✓') ? '#6ee7b7' : '#fda4af',
                    }}
                  >
                    {backupStatusMsg}
                  </div>
                )}
              </div>

              {/* Per-Agent -> Per-User Dual Memory Layer (SQL Facts + pgvector Embeddings) */}
              <AgentMemoryPanel
                isOpen={accountModalOpen}
                agentHandle={authSession.iwalletSuinsName || authSession.iwalletAgentName}
              />

              {/* Fund Agent iWallet Externally from Slush Wallet */}
              <div
                style={{
                  background: 'rgba(255, 138, 43, 0.08)',
                  border: '1px solid rgba(255, 138, 43, 0.28)',
                  borderRadius: 14,
                  padding: '12px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 700, color: '#ffb366' }}>
                  Fund Agent iWallet from Slush Wallet
                </div>
                <div style={{ fontSize: 11, color: 'rgba(255, 247, 237, 0.72)', lineHeight: 1.45 }}>
                  Send SUI or USDC from your <strong>Slush wallet</strong> directly to{' '}
                  <code>{authSession.iwalletSuinsName || shortAddr(verifiedIdentityId || authSession.iwalletIdentityId || '')}</code>{' '}
                  (<code>{shortAddr(verifiedIdentityId || authSession.iwalletIdentityId || '')}</code>), then stage incoming coins into your vault:
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => {
                      const target =
                        authSession.iwalletSuinsName ||
                        verifiedIdentityId ||
                        authSession.iwalletIdentityId ||
                        '';
                      navigator.clipboard.writeText(target);
                      setCopiedReceiptField(target);
                      setTimeout(() => setCopiedReceiptField(''), 1500);
                    }}
                    style={{
                      flex: 1,
                      background: 'linear-gradient(135deg, #10b981, #059669)',
                      border: 'none',
                      color: '#05060a',
                      borderRadius: 10,
                      padding: '8px 12px',
                      fontWeight: 700,
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    {copiedReceiptField ===
                    (authSession.iwalletSuinsName ||
                      verifiedIdentityId ||
                      authSession.iwalletIdentityId)
                      ? '✓ Copied Deposit Address'
                      : `Copy ${authSession.iwalletSuinsName || 'IIdentityV2 Address'}`}
                  </button>
                  <button
                    type="button"
                    disabled={stagingReceived}
                    onClick={() => handleStageReceivedCoins()}
                    style={{
                      background: 'rgba(255, 255, 255, 0.08)',
                      border: '1px solid rgba(255, 255, 255, 0.18)',
                      color: '#fff7ed',
                      borderRadius: 10,
                      padding: '8px 12px',
                      fontWeight: 600,
                      fontSize: 11.5,
                      cursor: 'pointer',
                    }}
                    title="Stages incoming transfer-to-object coins into your IIdentityV2 vault"
                  >
                    {stagingReceived ? 'Staging...' : 'Stage Incoming Coins'}
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  onClick={() => {
                    setAccountModalOpen(false);
                    setActiveDrawer('wallet');
                  }}
                  style={{
                    background: 'rgba(255, 138, 43, 0.16)',
                    border: '1px solid rgba(255, 138, 43, 0.4)',
                    color: '#ffb366',
                    borderRadius: 10,
                    padding: '8px 14px',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Open iWallet Vault Drawer
                </button>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    onClick={openDeleteAgentModal}
                    style={{
                      background: 'rgba(244, 63, 94, 0.1)',
                      border: '1px solid rgba(244, 63, 94, 0.35)',
                      color: '#fda4af',
                      borderRadius: 10,
                      padding: '8px 12px',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Delete Agent
                  </button>
                  <button
                    type="button"
                    onClick={handleLogout}
                    style={{
                      background: 'rgba(244, 63, 94, 0.14)',
                      border: '1px solid rgba(244, 63, 94, 0.35)',
                      color: '#fda4af',
                      borderRadius: 10,
                      padding: '8px 14px',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Sign Out
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* DELETE AGENT & MOVE ASSETS MODAL (Passkey-Authenticated Vault Sweep + SuiNS Leaf Release) */}
      {deleteAgentModalOpen && authSession && Boolean(authSession.iwalletIdentityId) && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(4, 2, 0, 0.88)',
            zIndex: 86,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 18,
          }}
          onClick={() => {
            if (!sweepBusy && !deleteAgentBusy) setDeleteAgentModalOpen(false);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 480,
              background:
                'linear-gradient(180deg, rgba(22, 11, 5, 0.98) 0%, rgba(9, 4, 2, 0.99) 100%)',
              border: '1px solid rgba(244, 63, 94, 0.45)',
              borderRadius: 24,
              padding: 24,
              boxShadow: '0 28px 80px rgba(0, 0, 0, 0.9)',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              color: '#fff7ed',
              maxHeight: '90vh',
              overflowY: 'auto',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
              <div>
                <div style={{ fontSize: 17.5, fontWeight: 700, color: '#fecdd3' }}>
                  Delete Agent &amp; Move Assets
                </div>
                <div style={{ fontSize: 12, color: 'rgba(255, 247, 237, 0.72)', marginTop: 4, lineHeight: 1.45 }}>
                  Releases <code>{authSession.iwalletSuinsName || 'your .iwallet.sui name'}</code> on Sui Testnet and unlinks this agent so you can create a new iWallet immediately to trade.
                </div>
              </div>
              <button
                type="button"
                disabled={sweepBusy || deleteAgentBusy}
                onClick={() => setDeleteAgentModalOpen(false)}
                style={{
                  background: 'rgba(255,255,255,0.08)',
                  border: '1px solid rgba(255,255,255,0.18)',
                  color: '#fff7ed',
                  width: 28,
                  height: 28,
                  borderRadius: 999,
                  cursor: sweepBusy || deleteAgentBusy ? 'not-allowed' : 'pointer',
                  fontSize: 12,
                  flexShrink: 0,
                }}
              >
                ✕
              </button>
            </div>

            <div
              style={{
                background:
                  deleteVaultHoldings.length > 0
                    ? 'rgba(244, 63, 94, 0.1)'
                    : 'rgba(16, 185, 129, 0.08)',
                border:
                  deleteVaultHoldings.length > 0
                    ? '1px solid rgba(253, 164, 175, 0.35)'
                    : '1px solid rgba(52, 211, 153, 0.32)',
                borderRadius: 14,
                padding: '12px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: deleteVaultHoldings.length > 0 ? '#fda4af' : '#6ee7b7' }}>
                  {deleteVaultLoading
                    ? 'Checking live Sui Testnet vault holdings...'
                    : deleteVaultHoldings.length > 0
                      ? '⚠ Vault Holds Assets — Move Everything First'
                      : '✓ Vault Balance Is 0 (Safe to Delete)'}
                </span>
                <button
                  type="button"
                  disabled={deleteVaultLoading || sweepBusy || deleteAgentBusy}
                  onClick={() => void refreshDeleteVaultHoldings()}
                  style={{
                    background: 'rgba(255,255,255,0.08)',
                    border: '1px solid rgba(255,255,255,0.18)',
                    color: '#fed7aa',
                    borderRadius: 6,
                    padding: '3px 8px',
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Refresh
                </button>
              </div>

              {deleteVaultHoldings.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {deleteVaultHoldings.map((h, idx) => (
                    <div
                      key={`${h.coinType}:${idx}`}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        background: 'rgba(0,0,0,0.28)',
                        borderRadius: 8,
                        padding: '6px 10px',
                        fontSize: 12,
                      }}
                    >
                      <span style={{ fontWeight: 600, color: '#fff7ed' }}>
                        {h.symbol} ({h.name})
                      </span>
                      <span style={{ fontFamily: 'monospace', fontWeight: 700, color: '#fda4af' }}>
                        {h.formattedBalance}
                      </span>
                    </div>
                  ))}
                  <div style={{ fontSize: 11, color: 'rgba(255, 247, 237, 0.68)', lineHeight: 1.4, marginTop: 2 }}>
                    Agent deletion is blocked until all staged and incoming funds are transferred to your destination address using your Passkey.
                  </div>
                </div>
              ) : (
                !deleteVaultLoading && (
                  <div style={{ fontSize: 11.2, color: 'rgba(209, 250, 229, 0.85)', lineHeight: 1.45 }}>
                    No coins or tokens remain in <code>IIdentityV2</code>. Authenticate with your Passkey below to release your subdomain and unlock creating a new Agent.
                  </div>
                )
              )}
            </div>

            {!deleteVaultLoading && deleteVaultHoldings.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <label style={{ fontSize: 11.5, fontWeight: 700, color: '#fed7aa' }}>
                      Destination Sui Address or .sui Handle
                    </label>
                    {preparedSweep && (
                      <button
                        type="button"
                        disabled={sweepBusy}
                        onClick={() => setPreparedSweep(null)}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#93c5fd',
                          fontSize: 10.5,
                          textDecoration: 'underline',
                          cursor: 'pointer',
                        }}
                      >
                        Edit Destination
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    disabled={sweepBusy || Boolean(preparedSweep)}
                    value={sweepDestinationInput}
                    onChange={(e) => setSweepDestinationInput(e.target.value)}
                    placeholder="0x... or yourname.sui"
                    style={{
                      background: 'rgba(255, 255, 255, 0.06)',
                      border: '1px solid rgba(255, 165, 90, 0.4)',
                      borderRadius: 12,
                      padding: '10px 12px',
                      color: '#fff7ed',
                      fontSize: 12.5,
                      fontFamily: 'monospace',
                      outline: 'none',
                    }}
                  />
                </div>

                {!preparedSweep ? (
                  <button
                    type="button"
                    disabled={sweepBusy || !sweepDestinationInput.trim()}
                    onClick={handlePrepareAssetSweep}
                    style={{
                      background: 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)',
                      border: '1px solid rgba(253, 230, 138, 0.45)',
                      color: '#05060a',
                      borderRadius: 12,
                      padding: '11px 16px',
                      fontSize: 13,
                      fontWeight: 700,
                      cursor: sweepBusy ? 'wait' : 'pointer',
                    }}
                  >
                    {sweepBusy ? 'Building Sweep Transaction...' : '1. Prepare Move Transaction'}
                  </button>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div
                      style={{
                        background: 'rgba(16, 185, 129, 0.09)',
                        border: '1px solid rgba(52, 211, 153, 0.3)',
                        borderRadius: 10,
                        padding: '8px 10px',
                        fontSize: 11.2,
                        color: '#a7f3d0',
                      }}
                    >
                      Ready to move 100% of vault assets to{' '}
                      <code style={{ wordBreak: 'break-all' }}>{preparedSweep.destinationAddress}</code>.
                    </div>
                    <button
                      type="button"
                      disabled={sweepBusy}
                      onClick={handleExecuteAssetSweep}
                      style={{
                        background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                        border: '1px solid rgba(110, 231, 183, 0.5)',
                        color: '#05060a',
                        borderRadius: 12,
                        padding: '11px 16px',
                        fontSize: 13,
                        fontWeight: 700,
                        cursor: sweepBusy ? 'wait' : 'pointer',
                      }}
                    >
                      {sweepBusy ? 'Authorizing & Moving Assets...' : '2. Authenticate Passkey & Move All Assets'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {!deleteVaultLoading && deleteVaultHoldings.length === 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: '#fed7aa', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={resetPasskeyOnDelete}
                    onChange={(e) => setResetPasskeyOnDelete(e.target.checked)}
                    disabled={deleteAgentBusy}
                  />
                  <span>Also unlink saved Passkey from this Google account</span>
                </label>

                <button
                  type="button"
                  disabled={deleteAgentBusy || !deletePasskeyChallenge}
                  onClick={handleConfirmDeleteAgent}
                  style={{
                    background: 'linear-gradient(135deg, #e11d48 0%, #be123c 100%)',
                    border: '1px solid rgba(253, 164, 175, 0.45)',
                    color: '#fff7ed',
                    borderRadius: 12,
                    padding: '12px 16px',
                    fontSize: 13.5,
                    fontWeight: 700,
                    cursor: deleteAgentBusy || !deletePasskeyChallenge ? 'wait' : 'pointer',
                  }}
                >
                  {deleteAgentBusy
                    ? 'Verifying Passkey & Deleting Agent...'
                    : !deletePasskeyChallenge
                      ? 'Preparing Passkey Challenge...'
                      : 'Authenticate Passkey & Delete Agent'}
                </button>
              </div>
            )}

            {deleteAgentError && (
              <div style={{ fontSize: 12, color: '#fda4af', lineHeight: 1.4 }}>{deleteAgentError}</div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                disabled={sweepBusy || deleteAgentBusy}
                onClick={() => setDeleteAgentModalOpen(false)}
                style={{
                  background: 'rgba(255,255,255,0.08)',
                  border: '1px solid rgba(255,255,255,0.18)',
                  color: '#fff7ed',
                  borderRadius: 10,
                  padding: '7px 14px',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
