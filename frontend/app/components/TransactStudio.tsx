'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Transaction } from '@mysten/sui/transactions';
import AnonLiveHud from './AnonLiveHud';
import VoiceBarcodeWave from './VoiceBarcodeWave';
import AgentMemoryPanel from './AgentMemoryPanel';
import MemWalBackupPanel from './MemWalBackupPanel';
import { VaultSendAssetsCard } from './VaultSendAssetsCard';
import { collapseTurnEchoes } from '../lib/chatEchoCollapse';
import {
  applyFinalInputTranscript,
  applyFinalOutputTranscript,
  applyTurnArtifacts,
} from '../lib/liveTurnReducer';
import AppUpdateFlashBanner from './AppUpdateFlashBanner';
import IWalletLogo from './IWalletLogo';
import NotificationsPopover, {
  type NotificationInboxItem,
} from './NotificationsPopover';
import SquadsTreasuryTab from './SquadsTreasuryTab';
import SuiMultisigTreasuryTab from './SuiMultisigTreasuryTab';
import SystemAlertNotificationFrame from './SystemAlertNotificationFrame';
import WatchersSettingsTab from './WatchersSettingsTab';
import MarketNewsMarquee from './MarketNewsMarquee';
import type { LiveWireWatcherFocus } from './LiveWireWatcherView';
import OnboardingFlowModal, { type OnboardingStep } from './OnboardingFlowModal';
import PortfolioOverviewModal, {
  formatUsdBalance,
  useLiveTokenUsdPrices,
  type PortfolioAssetRowClient,
} from './PortfolioOverviewModal';
import SolanaLogo from './SolanaLogo';
import StellarLogo from './StellarLogo';
import SuiLogo from './SuiLogo';
import ChainNetworkSwitcherCard, {
  CompactChainNetworkPill,
  formatSolanaClusterLabel,
  formatStellarNetworkLabel,
  formatSuiNetworkLabel,
  type ChainDeploymentsMetadata,
} from './ChainNetworkSwitcherCard';
import { ShimmerListRows } from './ShimmerSkeleton';
import ThemeBootScreen from './ThemeBootScreen';
import SpatialConversationStage, {
  formatTurnClockTime,
  sanitizeAgentDisplayText,
  type SpatialConversationStageHandle,
} from './SpatialConversationStage';
import {
  filterValidA2UISurfaces,
  type A2UIActionDispatchResult,
  type A2UIActionEnvelopeClient,
  type A2UISurfaceEnvelopeClient,
} from '../lib/a2ui';
import { describePendingZkIntentUi } from '../lib/sanitizeDisplayText';
import {
  countChatSearchCategories,
  mergeLocalAndServerSearchHits,
  searchChatMessages,
  shortDigest,
  type ChatSearchCategoryCounts,
  type ChatSearchFilter,
  type ServerChatSearchHit,
} from '../lib/chatSearch';
import {
  DURABLE_RECONCILE_VERSION,
  getLocalChatDagEngine,
  resolveLocalRoomKey,
} from '../lib/localChatDagStore';
import ConversationSidebar from './ConversationSidebar';
import {
  getStudioTheme,
  getTelegramWallpaperStyle,
  loadChatWallpaperEnabled,
  saveChatWallpaperEnabled,
  STUDIO_SLASH_COMMANDS,
  type StudioSlashCommand,
  type StudioThemeMode,
} from '../lib/studioTheme';
import {
  DEFAULT_CONVERSATION_TITLE,
  MAIN_CONVERSATION_ID,
  buildMessagePreview,
  conversationPath,
  createConversationMeta,
  deriveInstantConversationTitle,
  isEmptyDraftConversation,
  loadConversationState,
  loadThreadComposerDraft,
  mergeConversationStates,
  parseConversationPath,
  pruneAbandonedEmptyDrafts,
  requestAiConversationTitle,
  resolveRouteConversation,
  resolveThreadRoomKey,
  sanitizeConversationId,
  sanitizeConversationTitle,
  saveConversationState,
  saveThreadComposerDraft,
  type ChatConversationMeta,
} from '../lib/chatConversations';
import {
  deleteChatDagFromLocalMachineDaemon,
  loadChatDagFromLocalMachineDaemon,
  mirrorChatDagToLocalMachineDaemon,
} from '../lib/localSignerClient';
import {
  pullChatDagSegmentsFromMemWal,
  pushChatDagSegmentsToMemWal,
} from '../lib/memwalChatSyncClient';
import {
  compareSameTimestampChatOrder,
  formatReceiptDateTime,
  formatTooltipFullDateTime,
  hasExplicitCalendarDate,
  nextMonotonicChatTimestampMs,
  resolveMessageTimestampMs,
} from '../lib/chatTimestamps';
import {
  isValidChatChartSpec,
  type ChatChartSpecClient,
} from './EChartsVisualizationCard';
import type {
  NftArtStudioPayloadClient,
  NftArtworkSelection,
  SelectedNftArtworkClient,
} from '../lib/dicebearCatalog';
import FrostedGrainBackdrop from './FrostedGrainBackdrop';
import { useResetIsolationBoundary, useStudioTheme } from '../providers';
import { getOrCreateTabSessionId, useSessionStore } from '../lib/sessionStore';
import {
  useIsolatedAgentPortfolioQuery,
  useIsolatedVaultPoliciesQuery,
  useIsolatedVoicePersonaQuery,
  useIsolatedWalletBalanceQuery,
} from '../lib/useIsolatedQueries';
import {
  aggregateProfileBalances,
  inferCoinDecimals,
  sumVaultHoldingsByCoinType,
} from '../lib/vaultBalances';
import {
  clearPendingZkIntentsSession,
  clearUserWorkspaceSnapshots,
  extractMessagesForConversation,
  isValidDrawerId,
  isValidMarketView,
  isValidSettingsTab,
  loadComposerDraft,
  loadPendingZkIntentsSession,
  loadSettingsScrollTop,
  loadSettingsWorkspace,
  loadStudioWorkspace,
  readSettingsTabFromUrl,
  resolveWorkspaceUserKey,
  saveComposerDraft,
  savePendingZkIntentsSession,
  saveSettingsScrollTop,
  saveSettingsWorkspace,
  saveStudioWorkspace,
  syncSettingsTabToUrl,
  type ChainNetworksState,
  type SolanaClusterId,
  type StellarNetworkId,
  type SuiNetworkId,
} from '../lib/workspaceState';
import {
  ActivePolicySummary,
  CoinPolicySummary,
  checkAgentCallNameAvailability,
  clearGoogleSession,
  deleteAgentWithPasskey,
  deriveUnifiedSuiNSLabel,
  executeAccountAssetSweep,
  executeOwnerDirectSend,
  executePendingZkBundle,
  executePendingZkIntent,
  executePolicyBudgetUpdate,
  executeTrustedRecipientUpdate,
  executeZkKeyReset,
  fetchAccountHistory,
  fetchAccountHoldings,
  fetchAccountPasskeyChallenge,
  fetchPlatformUsers,
  getBackendBaseUrl,
  getStoredGoogleSession,
  GoogleAuthSession,
  ingestAgentMemoryFile,
  isValidPasskeyCredential,
  migrateVaultOffSealToAes,
  OnChainIWalletVerification,
  PendingOwnerSendState,
  PlatformDirectoryUser,
  PreparedTrustedRecipientUpdate,
  prepareAccountAssetSweep,
  prepareOwnerDirectSend,
  preparePolicyBudgetUpdate,
  prepareTrustedRecipientUpdate,
  prepareZkKeyReset,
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
  TrustedRecipientSummary,
  unstageLegacyVaultBalances,
  VaultHoldingSummary,
  verifyIIdentityOnChain,
} from '../lib/googleAuth';
import {
  DirectZkSecretExportFile,
  EncryptedZkBackupFile,
  exportDirectZkSecret,
  generateClientPoseidonIdentity,
  importDirectZkSecret,
  importEncryptedKeyBackup,
  inspectLocalZkVault,
  loadLocalZkSecret,
  LocalZkSecretRecord,
  LocalZkVaultInspection,
  parseZkKeyImportInput,
  PendingZkIntentClient,
  provePendingZkBundleOnDevice,
  provePendingZkIntentOnDevice,
  saveLocalZkSecret,
  saveMigratedLocalZkSecret,
  serializeDirectZkSecretCode,
  syncBrowserKeyToMachineVault,
} from '../lib/zkClient';
import {
  AUTH_EXPIRED_EVENT,
  backendFetch,
  clearBackendSession,
  getActiveCompositeSessionHeader,
  storeSession,
} from '../lib/backendFetch';
import { buildCoinCalibrationScale, clampBudgetIncrease } from '../lib/budgetCalibration';
import BudgetCalibrationFader from './BudgetCalibrationFader';
import SuiMarketIntelTerminal from './SuiMarketIntelTerminal';
import NftKioskStudioPanel from './NftKioskStudioPanel';
import SolanaRailPanel from './SolanaRailPanel';
import SolanaPriceGuardCard from './SolanaPriceGuardCard';
import { useSolanaVaultRail } from '../lib/useSolanaVaultRail';
import { useStellarVaultRail } from '../lib/useStellarVaultRail';
import { proveStellarWithdrawOnDevice } from '../lib/stellarZkClient';
import {
  getStellarExplorerBaseUrlClient,
  getStellarNativeSacClient,
} from '../utils/constants';
import {
  getOrCreateDeviceSolanaOwner,
  signSolanaPasskeyApproval,
  signSolanaVersionedTxOnDevice,
} from '../lib/solanaZkClient';
import {
  buildActiveHistoryContext,
  filterHistoryRows,
  matchActiveHistoryVoiceCommand,
  normalizeHistoryPanelData,
  type HistoryFilterTab,
  type HistoryPanelData,
} from '../lib/historyVoiceCommands';
import {
  reduceLiveWorkerProgressRun,
  type LiveWorkerProgressRun,
  type LiveWorkerTraceSummary,
} from '../lib/liveVoiceDiagnostics';
import { useGeminiLiveVoice } from '../lib/useGeminiLiveVoice';
import { useScreenWakeLock, type WakeLockStatus } from '../lib/mobileWakeLock';
import {
  useVaultEventsSocket,
  type SystemAlertSocketPayload,
  type VaultBalanceSnapshotPayload,
} from '../lib/useVaultEventsSocket';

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
    | 'SWAP'
    | 'LIMIT_ORDER'
    | 'CANCEL_ORDER'
    | 'CLOSE'
    | 'GRADUATE'
    | 'POLICY'
    | 'VALIDATION'
    | 'TRANSFER'
    | 'RECEIVE'
    | 'NFT'
    | 'OTHER';
  title: string;
  subtitle: string;
  status: 'CONFIRMED' | 'FAILED';
  timestamp: string;
  summarySteps: string[];
  metrics: Array<{ label: string; value: string }>;
  transactions: Array<{ label: string; digest: string; suiscanUrl: string }>;
  objects: Array<{ label: string; id: string; suiscanUrl?: string }>;
  previewImageUrls?: string[];
  previewItems?: Array<{
    id: string;
    name: string;
    imageUrl: string;
    edition?: number;
    suiscanUrl?: string;
    priceSui?: number | null;
  }>;
}

function resolveDisplayArtworkUrl(rawUrl: string): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  const dicebearPrefix = 'https://api.dicebear.com/11.x/';
  if (clean.startsWith(dicebearPrefix)) {
    const rest = clean.slice(dicebearPrefix.length);
    const base = getBackendBaseUrl().replace(/\/$/, '');
    return base ? `${base}/api/nft-studio/art/dicebear/${rest}` : `/api/nft-studio/art/dicebear/${rest}`;
  }
  return clean;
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
    decimals?: number;
    balanceRaw: string;
    stagedRaw?: string;
    receivingRaw?: string;
    relayerRaw?: string;
    balanceHuman?: number;
    balanceFormatted: string;
    formattedBalance?: string;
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
  createdAtMs?: number;
  role: 'user' | 'agent';
  text: string;
  timestamp?: string;
  steps?: ToolStep[];
  receipts?: ExecutionReceipt[];
  charts?: ChatChartSpecClient[];
  nftArtStudio?: NftArtStudioPayloadClient;
  a2uiSurfaces?: A2UISurfaceEnvelopeClient[];
  workerTrace?: LiveWorkerTraceSummary;
  animateReveal?: boolean;
  fromLiveTool?: boolean;
  pendingZkIntentId?: string;
}

function createChatMsgId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function isAuthRequiredErrorText(status?: number, text?: string | null): boolean {
  if (status === 401) return true;
  const s = String(text || '').trim();
  if (!s) return false;
  return (
    /authentication\s+required/i.test(s) ||
    /sign\s+in\s+via\s+\/auth\/google/i.test(s) ||
    /session\s+expired/i.test(s) ||
    /missing\s+or\s+expired\s+session/i.test(s) ||
    /invalid\s+or\s+expired\s+session/i.test(s)
  );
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
  turnCreatedAtMs,
  onDismiss,
  onOpenMarket,
}: {
  receipt: ExecutionReceipt;
  turnCreatedAtMs?: number;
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
        background: 'rgba(14, 14, 14, 0.96)',
        border: '1px solid rgba(255, 255, 255, 0.18)',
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
            <span
              title={formatTooltipFullDateTime(turnCreatedAtMs, receipt.timestamp)}
              style={{ fontSize: 11, color: 'rgba(255,255,255,0.56)', fontFamily: 'monospace' }}
            >
              {formatReceiptDateTime(receipt.timestamp, turnCreatedAtMs)}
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

      {Array.isArray(receipt.previewImageUrls) && receipt.previewImageUrls.length > 0 && (
        <div
          style={{
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
            marginBottom: 8,
          }}
        >
          {receipt.previewImageUrls.slice(0, 10).map((imgUrl, pIdx) => (
            <div
              key={`${imgUrl}-${pIdx}`}
              style={{
                width: 72,
                height: 72,
                borderRadius: 12,
                overflow: 'hidden',
                border: '1px solid rgba(251, 52, 1, 0.42)',
                background: 'rgba(18, 10, 8, 0.88)',
                boxShadow: '0 4px 12px rgba(0, 0, 0, 0.35)',
                flexShrink: 0,
              }}
            >
              <img
                src={resolveDisplayArtworkUrl(imgUrl)}
                alt={`NFT Artwork ${pIdx + 1}`}
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            </div>
          ))}
        </div>
      )}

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
                  {tx.suiscanUrl.includes('solana.com') ? 'Solana Explorer ↗' : 'Suiscan ↗'}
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
                {obj.id && obj.id.length >= 20 && (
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
  onToggleMute,
  onEndVoice,
  onInterruptSpeaking,
  onResumeVoice,
  onRetryWakeLock,
  onSendPrompt,
  isAuthenticated,
  isMobile = false,
  isSessionReady,
  isLiveActive,
  isLiveMuted = false,
  isStartingMic,
  isStandbyWake,
  isLiveConnecting,
  isLiveRecovering = false,
  needsTapToResume = false,
  wakeLockStatus = 'idle',
  liveError = null,
  aiState = 'idle',
  interactionLevel = 0,
  interactionLevelRef,
  orbPaused = false,
  themeMode = 'light',
  centeredHero = false,
  draftInjection = null,
  conversationId,
  initialDraft = '',
  onDraftChange,
}: {
  audioPermission: 'checking' | 'granted' | 'prompt' | 'denied';
  requestingAudio: boolean;
  onRequestAudio: () => Promise<boolean>;
  onStartVoice: () => void;
  onToggleMute?: () => void;
  onEndVoice?: () => void;
  onInterruptSpeaking?: () => void;
  onResumeVoice?: () => void;
  onRetryWakeLock?: () => void;
  onSendPrompt: (text: string) => void;
  isAuthenticated: boolean;
  isMobile?: boolean;
  isSessionReady?: boolean;
  isLiveActive?: boolean;
  isLiveMuted?: boolean;
  isStartingMic?: boolean;
  isStandbyWake?: boolean;
  isLiveConnecting?: boolean;
  isLiveRecovering?: boolean;
  needsTapToResume?: boolean;
  wakeLockStatus?: WakeLockStatus;
  liveError?: string | null;
  aiState?: 'idle' | 'listening' | 'thinking' | 'speaking';
  interactionLevel?: number;
  interactionLevelRef?: React.RefObject<number>;
  orbPaused?: boolean;
  themeMode?: StudioThemeMode;
  centeredHero?: boolean;
  draftInjection?: { text: string; nonce: number } | null;
  conversationId?: string;
  initialDraft?: string;
  onDraftChange?: (draft: string) => void;
}) {
  const theme = getStudioTheme(themeMode);
  const [composerFocused, setComposerFocused] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [chatInput, setChatInput] = useState(() => initialDraft || '');
  const lastAppliedDraftRef = useRef<string>(initialDraft || '');
  const lastConvIdRef = useRef<string | undefined>(conversationId);
  const lastInjectNonceRef = useRef<number>(0);

  useEffect(() => {
    if (draftInjection && draftInjection.nonce !== lastInjectNonceRef.current) {
      lastInjectNonceRef.current = draftInjection.nonce;
      setChatInput(draftInjection.text);
      window.requestAnimationFrame(() => {
        if (inputRef.current) {
          inputRef.current.focus();
          const len = draftInjection.text.length;
          inputRef.current.setSelectionRange(len, len);
          syncComposerHeight(inputRef.current);
        }
      });
    }
  }, [draftInjection]);

  useEffect(() => {
    if (conversationId !== lastConvIdRef.current) {
      lastConvIdRef.current = conversationId;
      lastAppliedDraftRef.current = initialDraft || '';
      setChatInput(initialDraft || '');
      return;
    }
    if (initialDraft !== lastAppliedDraftRef.current) {
      lastAppliedDraftRef.current = initialDraft;
      setChatInput((prev) => (prev.trim() ? prev : initialDraft));
    }
  }, [initialDraft, conversationId]);

  useEffect(() => {
    onDraftChange?.(chatInput);
  }, [chatInput, onDraftChange]);
  const [attachedFile, setAttachedFile] = useState<{
    name: string;
    excerpt: string;
    chunksStored: number;
  } | null>(null);
  const [ingestingFile, setIngestingFile] = useState(false);
  const [fileStatusMsg, setFileStatusMsg] = useState<string | null>(null);
  const soonTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  const syncComposerHeight = useCallback(
    (el?: HTMLTextAreaElement | null) => {
      const target = el ?? inputRef.current;
      if (!target) return;
      const maxHeight = isMobile ? 160 : 210;
      target.style.height = 'auto';
      const nextHeight = Math.min(target.scrollHeight, maxHeight);
      target.style.height = `${nextHeight}px`;
      target.style.overflowY = target.scrollHeight > maxHeight ? 'auto' : 'hidden';
    },
    [isMobile]
  );

  useEffect(() => {
    syncComposerHeight();
  }, [chatInput, syncComposerHeight]);

  useEffect(() => {
    const onResize = () => syncComposerHeight();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [syncComposerHeight]);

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
  const canSendComposer = Boolean(chatInput.trim() || attachedFile);

  const flashFileNotice = (msg: string, ms = 3600) => {
    setFileStatusMsg(msg);
    if (soonTimerRef.current) clearTimeout(soonTimerRef.current);
    soonTimerRef.current = setTimeout(() => setFileStatusMsg(null), ms);
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const lowerName = file.name.toLowerCase();
    if (
      lowerName.endsWith('.iwallet-key.json') ||
      lowerName.endsWith('.pem') ||
      lowerName.endsWith('.key') ||
      lowerName.startsWith('.env')
    ) {
      flashFileNotice('Recovery files belong in Settings → Security.', 4200);
      return;
    }
    if (file.size > 64 * 1024) {
      flashFileNotice('Please choose a note or document under 64 KB.', 4000);
      return;
    }

    setIngestingFile(true);
    setFileStatusMsg('Saving to memory…');
    try {
      const content = await file.text();
      const res = await ingestAgentMemoryFile({
        fileName: file.name,
        content,
      });
      setAttachedFile({
        name: res.fileName,
        excerpt: res.previewExcerpt,
        chunksStored: res.chunksStored,
      });
      flashFileNotice('✓ Saved to memory', 3000);
      inputRef.current?.focus();
    } catch (err) {
      flashFileNotice(
        err instanceof Error ? err.message : 'Could not save file to memory',
        4200
      );
    } finally {
      setIngestingFile(false);
    }
  };

  const submitComposer = useCallback(() => {
    if (mentionOpen && filteredMentionUsers.length > 0) {
      const picked = filteredMentionUsers[mentionIndex] || filteredMentionUsers[0];
      if (picked) {
        insertMentionUser(picked);
        return;
      }
    }
    const rawVal = (inputRef.current?.value ?? chatInput).trim();
    if (!rawVal && !attachedFile) {
      return;
    }
    const typed = rawVal;
    const fileSnap = attachedFile;
    lastAppliedDraftRef.current = '';
    setChatInput('');
    if (inputRef.current) {
      inputRef.current.value = '';
      inputRef.current.style.height = 'auto';
      inputRef.current.style.overflowY = 'hidden';
    }
    onDraftChange?.('');
    setAttachedFile(null);
    setMentionQuery(null);
    setMentionSpan(null);
    const promptToSend = fileSnap
      ? typed
        ? `${typed}\n\n[Attached & embedded file "${fileSnap.name}": ${fileSnap.excerpt}]`
        : `Summarize the key contacts, preferences, or details from my attached file "${fileSnap.name}": ${fileSnap.excerpt}`
      : typed;
    onSendPrompt(promptToSend);
  }, [
    attachedFile,
    chatInput,
    filteredMentionUsers,
    insertMentionUser,
    mentionIndex,
    mentionOpen,
    onDraftChange,
    onSendPrompt,
  ]);

  const trimmedForSlash = chatInput.trimStart();
  const slashMatch = /^\/([a-zA-Z0-9_-]*)$/.exec(trimmedForSlash);
  const slashOpen = Boolean(slashMatch && !mentionOpen);
  const slashFilter = (slashMatch?.[1] || '').toLowerCase();
  const filteredSlashCommands = React.useMemo(
    () =>
      slashOpen
        ? STUDIO_SLASH_COMMANDS.filter(
            (c) =>
              !slashFilter ||
              c.command.toLowerCase().includes(slashFilter) ||
              c.label.toLowerCase().includes(slashFilter) ||
              c.description.toLowerCase().includes(slashFilter)
          )
        : [],
    [slashOpen, slashFilter]
  );

  useEffect(() => {
    setSlashIndex(0);
  }, [slashFilter, slashOpen]);

  const applySlashCommand = useCallback((cmd: StudioSlashCommand) => {
    setChatInput(cmd.template);
    window.requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        const len = cmd.template.length;
        inputRef.current.setSelectionRange(len, len);
        syncComposerHeight(inputRef.current);
      }
    });
  }, []);

  return (
    <form
      ref={formRef}
      className="luma-composer"
      onSubmit={(e) => {
        e.preventDefault();
        submitComposer();
      }}
      style={{
        width: '100%',
        maxWidth: centeredHero ? 720 : 740,
        margin: '0 auto',
        flexShrink: 0,
        zIndex: 35,
        background: 'transparent',
        border: 'none',
        padding: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        boxSizing: 'border-box',
        position: 'relative',
      }}
    >
      {slashOpen && filteredSlashCommands.length > 0 && (
        <div
          role="listbox"
          aria-label="iWallet skills and commands"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            ...(centeredHero && !isMobile ? { top: 'calc(100% + 10px)' } : { bottom: 'calc(100% + 8px)' }),
            background: theme.popoverBg,
            border: `1px solid ${theme.popoverBorder}`,
            borderRadius: 16,
            padding: 8,
            boxShadow: theme.popoverShadow,
            zIndex: 82,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            maxHeight: 'min(290px, 44dvh)',
            overflowY: 'auto',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '3px 8px 6px',
              fontSize: 11,
              fontWeight: 600,
              color: theme.textMuted,
              letterSpacing: '0.03em',
            }}
          >
            <span>SKILLS &amp; ACTIONS</span>
            <span>Enter to select</span>
          </div>
          {filteredSlashCommands.map((cmd, idx) => {
            const active = idx === slashIndex;
            return (
              <button
                key={cmd.command}
                type="button"
                role="option"
                aria-selected={active}
                onMouseEnter={() => setSlashIndex(idx)}
                onMouseDown={(ev) => {
                  ev.preventDefault();
                  applySlashCommand(cmd);
                }}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '8px 10px',
                  borderRadius: 10,
                  border: 'none',
                  background: active ? theme.popoverRowHoverBg : 'transparent',
                  color: theme.textPrimary,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <span
                    style={{
                      fontFamily: 'monospace',
                      fontSize: 12,
                      fontWeight: 700,
                      padding: '2px 7px',
                      borderRadius: 7,
                      background: theme.accentSoftBg,
                      color: theme.accent,
                      flexShrink: 0,
                    }}
                  >
                    {cmd.command}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: theme.textPrimary,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <span>{cmd.label}</span>
                      {cmd.badge && (
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 600,
                            padding: '1px 5px',
                            borderRadius: 5,
                            background: theme.badgeNewBg,
                            color: theme.badgeNewText,
                          }}
                        >
                          {cmd.badge}
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: theme.textMuted,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {cmd.description}
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {mentionOpen && (
        <div
          role="listbox"
          aria-label="On-chain platform users"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            ...(centeredHero && !isMobile ? { top: 'calc(100% + 10px)' } : { bottom: 'calc(100% + 8px)' }),
            background: theme.popoverBg,
            border: `1px solid ${theme.popoverBorder}`,
            borderRadius: 16,
            padding: 10,
            boxShadow: theme.popoverShadow,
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
              borderBottom: `1px solid ${theme.dividerLine}`,
              fontSize: 10.5,
              color: theme.textSecondary,
              fontWeight: 700,
              letterSpacing: '0.06em',
            }}
          >
            <span>PEOPLE</span>
            <span style={{ color: theme.textMuted, fontWeight: 500 }}>
              {mentionLoading ? 'Loading…' : `${filteredMentionUsers.length} available`}
            </span>
          </div>

          {mentionError ? (
            <div style={{ fontSize: 11.5, color: '#e11d48', padding: '6px 8px' }}>
              {mentionError}
            </div>
          ) : mentionLoading && filteredMentionUsers.length === 0 ? (
            <div style={{ padding: '4px 4px' }}>
              <ShimmerListRows count={3} compact label="Loading people" />
            </div>
          ) : filteredMentionUsers.length === 0 ? (
            <div style={{ fontSize: 11.5, color: theme.textMuted, padding: '8px 8px' }}>
              No one matching @{mentionQuery || ''} found.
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
                    borderRadius: 11,
                    border: active
                      ? `1px solid ${theme.accentBorder}`
                      : '1px solid transparent',
                    background: active ? theme.popoverRowHoverBg : 'transparent',
                    color: theme.textPrimary,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <div
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: '50%',
                        flexShrink: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 12.5,
                        fontWeight: 700,
                        color: '#ffffff',
                        background: u.isSelf
                          ? '#64748b'
                          : 'linear-gradient(135deg, #fb3401 0%, #b32300 100%)',
                      }}
                    >
                      {initial}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 13.5, fontWeight: 650, color: theme.textPrimary }}>
                          {u.handle}
                        </span>
                        <span
                          title="Verified on-chain SuiNS subdomain"
                          style={{
                            width: 14,
                            height: 14,
                            borderRadius: '50%',
                            background: '#10b981',
                            color: '#ffffff',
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
                            color: '#059669',
                            background: 'rgba(16, 185, 129, 0.12)',
                            border: '1px solid rgba(16, 185, 129, 0.28)',
                            borderRadius: 999,
                            padding: '1px 7px',
                          }}
                        >
                          {u.domain}
                        </span>
                        {u.isSelf && (
                          <span style={{ fontSize: 10, color: theme.textMuted }}>(You)</span>
                        )}
                      </div>
                      <span style={{ fontSize: 10.5, color: theme.textMuted, fontFamily: 'monospace' }}>
                        {u.spelled}
                      </span>
                    </div>
                  </div>
                  <span style={{ fontSize: 10.5, color: '#34d399', fontWeight: 600, flexShrink: 0 }}>
                    Verified
                  </span>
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
            background: theme.isDark ? 'rgba(251, 52, 1, 0.14)' : '#fff5f2',
            border: theme.isDark ? '1px solid rgba(251, 52, 1, 0.4)' : '1px solid #fecaca',
            borderRadius: 14,
            padding: '9px 12px',
            fontSize: 12,
            color: theme.isDark ? '#ffddd1' : '#991b1b',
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
              background: '#d42b00',
              border: '1px solid #d42b00',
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

      {isLiveActive && wakeLockStatus === 'denied' && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            background: theme.isDark ? 'rgba(251, 191, 36, 0.1)' : '#fffbeb',
            border: theme.isDark ? '1px solid rgba(251, 191, 36, 0.32)' : '1px solid #fde68a',
            borderRadius: 14,
            padding: '7px 11px',
            fontSize: 11.5,
            color: theme.isDark ? '#fde68a' : '#92400e',
          }}
        >
          <span style={{ lineHeight: 1.35 }}>
            Screen Wake Lock was blocked by the device (e.g. Low Power Mode). Keep screen lit to prevent OS sleep.
          </span>
          {onRetryWakeLock && (
            <button
              type="button"
              onClick={onRetryWakeLock}
              style={{
                background: 'rgba(251, 191, 36, 0.18)',
                border: '1px solid rgba(251, 191, 36, 0.45)',
                color: '#fef3c7',
                borderRadius: 999,
                padding: '4px 10px',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              Retry
            </button>
          )}
        </div>
      )}

      {attachedFile && (
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            alignSelf: 'flex-start',
            maxWidth: '100%',
            padding: '5px 10px 5px 12px',
            borderRadius: 999,
            background: theme.isDark ? 'rgba(16, 185, 129, 0.16)' : 'rgba(255, 255, 255, 0.94)',
            border: theme.isDark ? '1px solid rgba(52, 211, 153, 0.38)' : '1px solid #bbf7d0',
            color: theme.isDark ? '#a7f3d0' : '#166534',
            fontSize: 11.5,
            boxShadow: theme.tgIncomingBubbleShadow,
          }}
        >
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontWeight: 600,
            }}
          >
            {attachedFile.name} · Saved to memory
          </span>
          <button
            type="button"
            onClick={() => setAttachedFile(null)}
            style={{
              background: 'none',
              border: 'none',
              color: theme.isDark ? '#6ee7b7' : '#15803d',
              cursor: 'pointer',
              fontSize: 13,
              padding: '2px 4px',
              lineHeight: 1,
              flexShrink: 0,
            }}
            title="Remove attached file from prompt"
          >
            ✕
          </button>
        </div>
      )}

      {fileStatusMsg && (
        <div
          style={{
            alignSelf: 'flex-start',
            fontSize: 11.5,
            fontWeight: 550,
            padding: '5px 12px',
            borderRadius: 999,
            background: fileStatusMsg.startsWith('✓')
              ? theme.isDark
                ? 'rgba(16, 185, 129, 0.18)'
                : 'rgba(255, 255, 255, 0.94)'
              : theme.isDark
                ? 'rgba(251, 52, 1, 0.2)'
                : 'rgba(255, 245, 242, 0.96)',
            border: fileStatusMsg.startsWith('✓')
              ? theme.isDark
                ? '1px solid rgba(52, 211, 153, 0.4)'
                : '1px solid #bbf7d0'
              : theme.isDark
                ? '1px solid rgba(251, 52, 1, 0.45)'
                : '1px solid #fecaca',
            color: fileStatusMsg.startsWith('✓')
              ? theme.isDark
                ? '#6ee7b7'
                : '#166534'
              : theme.isDark
                ? '#ffb9a1'
                : '#991b1b',
            boxShadow: theme.tgIncomingBubbleShadow,
          }}
        >
          {fileStatusMsg}
        </div>
      )}

      {/* Slim Two-Row Elevated Composer Card in Translucent Frosted Glass (Base Design System) */}
      <div
        style={{
          width: '100%',
          background: theme.tgGlassBgStrong,
          backdropFilter: 'blur(24px) saturate(165%)',
          WebkitBackdropFilter: 'blur(24px) saturate(165%)',
          border: `1px solid ${composerFocused ? theme.composerFocusBorder : theme.tgGlassBorder}`,
          borderRadius: isMobile ? 18 : 20,
          padding: isMobile ? '8px 11px 6px' : '8px 13px 6px',
          boxShadow: theme.tgGlassShadow,
          display: 'flex',
          flexDirection: 'column',
          gap: 3,
          boxSizing: 'border-box',
          transition: 'border-color 0.18s ease, box-shadow 0.2s ease, background-color 0.2s ease',
        }}
      >
        <textarea
          ref={inputRef}
          data-chat-composer-input="true"
          rows={1}
          value={chatInput}
          onFocus={() => setComposerFocused(true)}
          onClick={(e) => {
            updateMentionFromValue(e.currentTarget.value, e.currentTarget.selectionStart);
          }}
          onSelect={(e) => {
            updateMentionFromValue(e.currentTarget.value, e.currentTarget.selectionStart);
          }}
          onBlur={(e) => {
            setComposerFocused(false);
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
            if (slashOpen && filteredSlashCommands.length > 0) {
              if (e.key === 'Escape') {
                e.preventDefault();
                setChatInput('');
                return;
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSlashIndex((i) => (i + 1) % filteredSlashCommands.length);
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSlashIndex(
                  (i) => (i - 1 + filteredSlashCommands.length) % filteredSlashCommands.length
                );
                return;
              }
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                const picked = filteredSlashCommands[slashIndex] || filteredSlashCommands[0];
                if (picked) {
                  e.preventDefault();
                  applySlashCommand(picked);
                  return;
                }
              }
            }
            if (mentionOpen) {
              if (e.key === 'Escape') {
                e.preventDefault();
                setMentionQuery(null);
                setMentionSpan(null);
                return;
              }
              if (filteredMentionUsers.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setMentionIndex((i) => (i + 1) % filteredMentionUsers.length);
                  return;
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setMentionIndex((i) => (i - 1 + filteredMentionUsers.length) % filteredMentionUsers.length);
                  return;
                } else if (e.key === 'Tab' || e.key === 'Enter') {
                  const picked = filteredMentionUsers[mentionIndex] || filteredMentionUsers[0];
                  if (picked) {
                    e.preventDefault();
                    insertMentionUser(picked);
                    return;
                  }
                }
              }
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submitComposer();
            }
          }}
          onChange={(e) => {
            const next = e.target.value;
            setChatInput(next);
            updateMentionFromValue(next, e.target.selectionStart);
            syncComposerHeight(e.currentTarget);
          }}
          placeholder={
            isMobile
              ? 'Type "/" for skills or @ to pay…'
              : 'Type "/" to invoke skills, @ to pay, or ask iWallet anything…'
          }
          style={{
            width: '100%',
            background: 'transparent',
            border: 'none',
            color: theme.textPrimary,
            fontFamily: 'inherit',
            fontSize: isMobile ? 16 : 14.5,
            lineHeight: 1.38,
            minHeight: 21,
            padding: 0,
            margin: 0,
            resize: 'none',
            overflowY: 'hidden',
            overflowWrap: 'anywhere',
            wordBreak: 'break-word',
            maxHeight: isMobile ? 160 : 210,
            outline: 'none',
            cursor: 'text',
            opacity: 1,
            display: 'block',
            boxSizing: 'border-box',
          }}
        />

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, position: 'relative' }}>
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.md,.markdown,.csv,.json,.tsv"
              style={{ display: 'none' }}
              onChange={handleFileSelected}
            />
            <button
              type="button"
              disabled={ingestingFile}
              onClick={() => {
                if (!isAuthenticated) {
                  flashFileNotice('Sign in first to attach files.');
                  return;
                }
                fileInputRef.current?.click();
              }}
              className="luma-composer-icon-btn"
              style={{
                width: 28,
                height: 28,
                borderRadius: '50%',
                background: attachedFile ? theme.accentSoftBg : 'transparent',
                border: attachedFile ? `1px solid ${theme.accentBorder}` : '1px solid transparent',
                color: attachedFile ? theme.accent : theme.iconBtnText,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: ingestingFile ? 'wait' : 'pointer',
                flexShrink: 0,
                overflow: 'hidden',
                transition: 'background 0.15s ease, color 0.15s ease',
              }}
              title="Attach a file or note to memory"
              aria-label="Attach file"
            >
              {ingestingFile ? (
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  style={{ opacity: 0.72 }}
                >
                  <path d="M5 22h14" />
                  <path d="M5 2h14" />
                  <path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22" />
                  <path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" />
                </svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
              )}
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {(() => {
              const prewarming = Boolean(isLiveConnecting && !isLiveActive && !isStartingMic);
              const showDuplexHud = Boolean(isLiveActive || isStartingMic);
              const canTapInterrupt = Boolean(showDuplexHud && aiState === 'speaking' && onInterruptSpeaking);

              return (
                <>
                  {showDuplexHud ? (
                    <AnonLiveHud
                      aiState={isStartingMic ? 'thinking' : aiState}
                      isStartingMic={Boolean(isStartingMic)}
                      isLiveMuted={Boolean(isLiveMuted)}
                      audioLevel={interactionLevel}
                      audioLevelRef={interactionLevelRef}
                      paused={orbPaused}
                      isMobile={isMobile}
                      theme={theme}
                      canTapInterrupt={canTapInterrupt}
                      onInterruptSpeaking={onInterruptSpeaking}
                      onToggleMute={onToggleMute}
                      onStartVoice={onStartVoice}
                      onEndVoice={onEndVoice}
                    />
                  ) : (
                    <>
                      {needsTapToResume && onResumeVoice ? (
                        <button
                          type="button"
                          onClick={onResumeVoice}
                          title="Phone unlocked or audio interrupted — tap once to reconnect live voice"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 7,
                            height: 32,
                            padding: isMobile ? '0 10px' : '0 12px',
                            borderRadius: 9,
                            background: theme.tgGlassPillBg,
                            border: `1px solid ${theme.tgGlassBorder}`,
                            color: theme.textPrimary,
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                            fontSize: 10.5,
                            fontWeight: 600,
                            letterSpacing: '0.08em',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          <span
                            aria-hidden="true"
                            style={{
                              width: 5,
                              height: 5,
                              borderRadius: 1,
                              background: '#fb3401',
                              animation: 'spatialPulseDot 1.2s ease-in-out infinite',
                            }}
                          />
                          <span>{isMobile ? 'RESUME' : 'PAUSED · RESUME'}</span>
                        </button>
                      ) : isLiveRecovering ? (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            height: 32,
                            padding: isMobile ? '0 9px' : '0 11px',
                            borderRadius: 9,
                            background: theme.tgGlassPillBg,
                            border: `1px solid ${theme.tgGlassBorder}`,
                            color: theme.textSecondary,
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                            fontSize: 10,
                            fontWeight: 600,
                            letterSpacing: '0.08em',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          <span
                            aria-hidden="true"
                            style={{
                              width: 5,
                              height: 5,
                              borderRadius: 1,
                              background: theme.textSecondary,
                              animation: 'spatialPulseDot 1.2s ease-in-out infinite',
                            }}
                          />
                          <span>RECONNECTING</span>
                        </span>
                      ) : null}

                      {!isMobile && (
                        <button
                          type="button"
                          onClick={() => {
                            setChatInput('/');
                            window.requestAnimationFrame(() => {
                              inputRef.current?.focus();
                            });
                          }}
                          title="Skills and actions (/)"
                          aria-label="Open skills menu"
                          style={{
                            width: 26,
                            height: 26,
                            borderRadius: 8,
                            border: 'none',
                            background: 'transparent',
                            color: theme.textMuted,
                            fontSize: 13,
                            fontFamily: 'monospace',
                            fontWeight: 600,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                          }}
                        >
                          /
                        </button>
                      )}

                      <button
                        type="button"
                        aria-pressed={false}
                        aria-label="Start Gemini Live voice"
                        onClick={onStartVoice}
                        className="luma-composer-mic-btn"
                        style={{
                          width: 28,
                          height: 28,
                          padding: 0,
                          borderRadius: 10,
                          background: 'transparent',
                          border: '1px solid transparent',
                          color: theme.textPrimary,
                          boxShadow: 'none',
                          opacity: 1,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          pointerEvents: 'auto',
                          flexShrink: 0,
                          position: 'relative',
                          transition: 'background 0.16s ease, color 0.16s ease',
                        }}
                        title={
                          prewarming
                            ? 'Preparing live voice… Click to start now'
                            : isSessionReady
                              ? 'Live Voice Ready — Click to Speak'
                              : isStandbyWake
                                ? 'Standby — Click Mic to Speak'
                                : liveError
                                  ? `Start Live Voice (${liveError})`
                                  : 'Start Live Voice'
                        }
                      >
                        <svg
                          width="15.5"
                          height="15.5"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.9"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                          <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                          <line x1="12" y1="19" x2="12" y2="22" />
                        </svg>
                      </button>
                    </>
                  )}
                </>
              );
            })()}

            {/* Base Design System Circular Send Up-Arrow Button */}
            <button
              type="submit"
              disabled={!canSendComposer}
              aria-label="Send message"
              className="luma-composer-mic-btn"
              style={{
                width: 28,
                height: 28,
                borderRadius: '50%',
                background: canSendComposer ? theme.sendActiveBg : theme.sendIdleBg,
                border: canSendComposer ? `1px solid ${theme.accentBorder}` : 'none',
                boxShadow: 'none',
                color: canSendComposer ? theme.sendActiveText : theme.sendIdleText,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: canSendComposer ? 'pointer' : 'default',
                flexShrink: 0,
                overflow: 'hidden',
                transition: 'background 0.16s ease, color 0.16s ease, transform 0.12s ease',
              }}
              title="Send message"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="19" x2="12" y2="5" />
                <polyline points="5 12 12 5 19 12" />
              </svg>
            </button>
          </div>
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

const EMPTY_CHAT_MESSAGES: ChatMessage[] = [];

type SettingsTabId =
  | 'profile'
  | 'voice'
  | 'vault'
  | 'watchers'
  | 'treasury'
  | 'memory'
  | 'security';

type StudioUrlMode = 'push' | 'replace' | 'none';

/** Updates the address bar without remounting the studio (each chat room has its own `/chat/<id>` link). */
function writeStudioUrl(path: string, mode: StudioUrlMode = 'push') {
  if (typeof window === 'undefined' || mode === 'none') return;
  const currentFull = `${window.location.pathname}${window.location.search}`;
  if (currentFull === path && !window.location.hash) return;
  try {
    if (mode === 'push') window.history.pushState({}, '', path);
    else window.history.replaceState({}, '', path);
  } catch {
    // ignore (sandboxed iframe / unsupported)
  }
}

export default function TransactStudio({
  initialView = 'hub',
  initialConversationId = null,
}: {
  initialView?: 'hub' | 'voice' | 'chat' | 'settings';
  /** Conversation id taken from the `/chat/[conversationId]` route; null for `/` (new chat room). */
  initialConversationId?: string | null;
}) {
  const router = useRouter();
  const routeEntryRef = useRef({ view: initialView, conversationId: initialConversationId });
  const [routeHydrated, setRouteHydrated] = useState(false);
  const routeNavRef = useRef<{
    openConversation: (id: string) => void;
    openNewChat: () => void;
  }>({ openConversation: () => {}, openNewChat: () => {} });
  const resetIsolationBoundary = useResetIsolationBoundary();
  const sessionStoreUserId = useSessionStore((s) => s.userId);
  const sessionStoreSessionId = useSessionStore((s) => s.sessionId);
  const bindSessionPrincipal = useSessionStore((s) => s.bindPrincipal);
  const patchStudioStore = useSessionStore((s) => s.patchStudio);
  const patchSettingsStore = useSessionStore((s) => s.patchSettings);

  const initialStoredUserKey =
    typeof window !== 'undefined' ? resolveWorkspaceUserKey(getStoredGoogleSession()) : null;
  const initialStudioSnap =
    typeof window !== 'undefined' ? loadStudioWorkspace(initialStoredUserKey) : null;
  const initialConversationsSnap =
    typeof window !== 'undefined' ? loadConversationState(initialStoredUserKey) : null;
  const initialSettingsSnap =
    typeof window !== 'undefined' ? loadSettingsWorkspace(initialStoredUserKey) : null;

  const [authSession, setAuthSession] = useState<GoogleAuthSession | null>(null);
  const [onChainIWallet, setOnChainIWallet] = useState<OnChainIWalletVerification | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>(() => {
    const urlTab = readSettingsTabFromUrl();
    if (urlTab) return urlTab;
    if (initialSettingsSnap?.settingsTab && isValidSettingsTab(initialSettingsSnap.settingsTab)) {
      return initialSettingsSnap.settingsTab;
    }
    return 'profile';
  });
  const [vaultChainTab, setVaultChainTab] = useState<'sui' | 'solana' | 'stellar'>('sui');
  const [selectedSolTokenMint, setSelectedSolTokenMint] = useState<string>(
    'So11111111111111111111111111111111111111112'
  );
  const [solCapMode, setSolCapMode] = useState<'daily' | 'perTx'>('daily');
  const [solBudgetDraft, setSolBudgetDraft] = useState<number>(0.1);
  const [solPerTxDraft, setSolPerTxDraft] = useState<number>(0.02);
  const [solZkRecipient, setSolZkRecipient] = useState<string>('');
  const [solZkAmount, setSolZkAmount] = useState<string>('0.005');
  const [selectedStellarTokenId, setSelectedStellarTokenId] = useState<string>(() =>
    getStellarNativeSacClient('testnet')
  );
  const [stellarCapMode, setStellarCapMode] = useState<'daily' | 'perTx'>('daily');
  const [stellarBudgetDraft, setStellarBudgetDraft] = useState<number>(20);
  const [stellarPerTxDraft, setStellarPerTxDraft] = useState<number>(5);
  const [stellarZkRecipient, setStellarZkRecipient] = useState<string>('');
  const [stellarZkAmount, setStellarZkAmount] = useState<string>('1');
  const [mobileSettingsShowList, setMobileSettingsShowList] = useState<boolean>(() => {
    const urlTab = readSettingsTabFromUrl();
    return !urlTab || urlTab === 'profile';
  });
  const [voicePersona, setVoicePersona] = useState<UserVoicePersonaClient>(() => {
    const saved = initialSettingsSnap?.voicePersona;
    if (saved && saved.voiceName) {
      return {
        gender: saved.gender === 'masculine' ? 'masculine' : 'feminine',
        voiceName: saved.voiceName as UserVoicePersonaClient['voiceName'],
        diction: (saved.diction as DictionStyleChoice) || 'conversational',
        accentLocale: (saved.accentLocale as AccentLocaleChoice) || 'en-US',
        customPersona: saved.customPersona || '',
      };
    }
    return DEFAULT_VOICE_PERSONA_CLIENT;
  });
  const readUpdatePreservedDraft = (): string | null => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = window.sessionStorage.getItem('iwallet:update_preserved_draft_v1');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (
        !parsed ||
        typeof parsed.draft !== 'string' ||
        !parsed.draft.trim() ||
        Date.now() - Number(parsed.savedAt || 0) > 120_000
      ) {
        return null;
      }
      if (
        initialStoredUserKey &&
        parsed.userKey &&
        String(parsed.userKey) !== String(initialStoredUserKey)
      ) {
        return null;
      }
      return parsed.draft;
    } catch {
      return null;
    }
  };
  const initialRecoveredDraft =
    readUpdatePreservedDraft() ??
    loadComposerDraft(initialStoredUserKey) ??
    initialStudioSnap?.composerDraft ??
    '';
  const [composerDraft, setComposerDraft] = useState<string>(() => initialRecoveredDraft);
  const composerDraftRef = useRef<string>(initialRecoveredDraft);
  const settingsMainRef = useRef<HTMLElement | null>(null);
  const hydratedWorkspaceKeyRef = useRef<string>('');
  const [savingVoicePersona, setSavingVoicePersona] = useState(false);
  const [voicePersonaStatus, setVoicePersonaStatus] = useState<string | null>(null);
  const voiceDbHydratedRef = useRef<boolean>(false);
  const voiceSaveSeqRef = useRef<number>(0);
  const chainNetworksDbHydratedRef = useRef<boolean>(false);
  const [chainNetworks, setChainNetworks] = useState<ChainNetworksState>(() => ({
    sui: initialSettingsSnap?.chainNetworks?.sui || 'testnet',
    solana: initialSettingsSnap?.chainNetworks?.solana || 'devnet',
    stellar: initialSettingsSnap?.chainNetworks?.stellar || 'testnet',
  }));
  const chainNetworksRef = useRef<ChainNetworksState>(chainNetworks);
  chainNetworksRef.current = chainNetworks;
  const [savingChainNetwork, setSavingChainNetwork] = useState<
    'sui' | 'solana' | 'stellar' | null
  >(null);
  const [chainNetworkStatus, setChainNetworkStatus] = useState<string | null>(null);
  const [chainDeployments, setChainDeployments] = useState<ChainDeploymentsMetadata | null>(null);
  const [suiServerDefaultNetwork, setSuiServerDefaultNetwork] = useState<SuiNetworkId>('testnet');
  const [suiHoldingsNetworkMeta, setSuiHoldingsNetworkMeta] = useState<{
    network: SuiNetworkId;
    vaultDeployedOnNetwork: boolean;
    packageConfigured: boolean;
    usdcCoinType?: string;
  } | null>(null);
  const reconnectPersonaRef = useRef<((previewPrompt?: string) => Promise<boolean>) | null>(null);
  const sendTextTurnToLiveRef = useRef<((text: string) => boolean) | null>(null);
  const syncTextTurnToLiveRef = useRef<((userText: string, agentReply: string) => void) | null>(null);
  const markConversationContextDirtyRef = useRef<(() => void) | null>(null);
  const isLiveMutedRef = useRef(false);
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
  const [unstagingVault, setUnstagingVault] = useState(false);
  const [unstageVaultStatus, setUnstageVaultStatus] = useState<{
    kind: 'success' | 'info' | 'error';
    text: string;
    txUrl?: string;
  } | null>(null);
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
    shortAddress?: string;
    isExternal?: boolean;
    recipientType?: 'platform_fuzzy' | 'external_address' | 'external_suins';
    asset: string;
    amount: string;
    exactMatch: boolean;
  } | null>(null);
  const [pendingOwnerSend, setPendingOwnerSend] = useState<PendingOwnerSendState | null>(null);
  const [pendingTrustedRecipient, setPendingTrustedRecipient] =
    useState<PreparedTrustedRecipientUpdate | null>(null);
  const [trustedRecipientBusy, setTrustedRecipientBusy] = useState(false);
  const [trustedRecipientError, setTrustedRecipientError] = useState<string | null>(null);
  const [pendingSolanaPtbPolicy, setPendingSolanaPtbPolicy] = useState<{
    policyTicket: string;
    action: 'init' | 'update';
    cluster: 'devnet' | 'mainnet-beta';
    authority: string;
    feePayer?: string;
    sponsored?: boolean;
    routerProgramId: string;
    policyPda: string;
    maxSpendCap: string;
    paused: boolean;
    whitelistedPrograms: string[];
    unsignedTransactionBase64: string;
    wireByteLength: number;
    challengeMessage: string;
  } | null>(null);
  const [solanaPtbPolicyBusy, setSolanaPtbPolicyBusy] = useState(false);
  const [solanaPtbPolicyError, setSolanaPtbPolicyError] = useState<string | null>(null);
  const [pendingStellarZkIntent, setPendingStellarZkIntent] = useState<{
    intentId: string;
    ownerAddress: string;
    vaultContractId: string;
    tokenContractId: string;
    symbol: string;
    decimals: number;
    recipientAddress: string;
    shortRecipient: string;
    amountUi: number;
    amountBaseUnits: string;
    network: 'testnet' | 'mainnet';
    explorerVaultUrl?: string | null;
  } | null>(null);
  const [stellarZkIntentBusy, setStellarZkIntentBusy] = useState(false);
  const [stellarZkIntentError, setStellarZkIntentError] = useState<string | null>(null);
  const [trustedRecipients, setTrustedRecipients] = useState<TrustedRecipientSummary[]>([]);
  const [platformGasStationAddr, setPlatformGasStationAddr] = useState<string | null>(null);
  const [newTrustedRecipientInput, setNewTrustedRecipientInput] = useState('');
  const [trustedAllowlistBusy, setTrustedAllowlistBusy] = useState(false);
  const [trustedAllowlistError, setTrustedAllowlistError] = useState<string | null>(null);
  const [trustedAllowlistSuccess, setTrustedAllowlistSuccess] = useState<string | null>(null);
  const [selectedNftArtwork, setSelectedNftArtwork] = useState<SelectedNftArtworkClient | null>(null);
  const [activeArtStudioTurnKey, setActiveArtStudioTurnKey] = useState<string | null>(null);
  const selectedNftArtworkRef = useRef<SelectedNftArtworkClient | null>(null);
  selectedNftArtworkRef.current = selectedNftArtwork;

  const handleNftArtworkSelectionChange = useCallback((sel: NftArtworkSelection) => {
    const customImageUrls =
      sel.mode === 'upload'
        ? (sel.selectedCustomImageUrls && sel.selectedCustomImageUrls.length > 0
            ? sel.selectedCustomImageUrls
            : sel.uploadedAssets.map((a) => a.url)
          ).filter(Boolean)
        : [];
    const next: SelectedNftArtworkClient | null =
      sel.mode === 'upload'
        ? customImageUrls.length > 0
          ? {
              mode: 'upload',
              collectionName: sel.collectionName || null,
              templateKind: sel.templateKind || null,
              ...(sel.projectUrl ? { projectUrl: sel.projectUrl } : {}),
              customImageUrls,
            }
          : null
        : {
            mode: 'dicebear',
            collectionName: sel.collectionName || null,
            templateKind: sel.templateKind || null,
            ...(sel.projectUrl ? { projectUrl: sel.projectUrl } : {}),
            dicebearStyle: sel.dicebearStyle,
            dicebearCategory: sel.dicebearCategory,
            dicebearSeedPrefix: sel.dicebearSeedPrefix,
            ...(sel.dicebearEditionSeeds?.length
              ? { dicebearEditionSeeds: sel.dicebearEditionSeeds }
              : {}),
            dicebearPaletteId: sel.dicebearPaletteId,
            dicebearBackground: sel.dicebearBackground,
            dicebearFormat: sel.dicebearFormat,
            dicebearAnimated: sel.dicebearAnimated,
            ...(sel.expressionPreset ? { expressionPreset: sel.expressionPreset } : {}),
            ...(sel.expressionMotion ? { expressionMotion: sel.expressionMotion } : {}),
            ...(typeof sel.expressionSpeed === 'number' ? { expressionSpeed: sel.expressionSpeed } : {}),
            ...(sel.expressionCustomFrames?.length
              ? { expressionCustomFrames: sel.expressionCustomFrames }
              : {}),
          };
    setSelectedNftArtwork((prev) => {
      if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
      return next;
    });
  }, []);
  const [ownerSendBusy, setOwnerSendBusy] = useState(false);
  const [ownerSendError, setOwnerSendError] = useState<string | null>(null);
  const [provingIntentId, setProvingIntentId] = useState<string | null>(null);
  const [provingStage, setProvingStage] = useState<'proving' | 'submitting' | null>(null);
  const provingIntentRef = useRef<string | null>(null);
  const zkSubmitAbortRef = useRef<AbortController | null>(null);
  const attemptedAutoProveIdsRef = useRef<Set<string>>(new Set());
  const pendingIntentsHydratedKeyRef = useRef<string>('');
  const recoveryPassInputRef = useRef<HTMLInputElement | null>(null);
  const settingsImportPassInputRef = useRef<HTMLInputElement | null>(null);
  const [intentProveError, setIntentProveError] = useState<string | null>(null);
  const [localZkSecretStatus, setLocalZkSecretStatus] = useState<{
    checked: boolean;
    hasLocalSecret: boolean;
    identityHashHex: string | null;
    activeSource: 'both' | 'machine' | 'browser' | 'none';
    browserOrigin: string;
    browserKeyCount: number;
    machineSignerReachable: boolean;
    machineVaultDir: string | null;
    machineKeyCount: number;
  }>({
    checked: false,
    hasLocalSecret: false,
    identityHashHex: null,
    activeSource: 'none',
    browserOrigin: '',
    browserKeyCount: 0,
    machineSignerReachable: false,
    machineVaultDir: null,
    machineKeyCount: 0,
  });
  const [syncingToMachineVault, setSyncingToMachineVault] = useState<boolean>(false);
  const [machineSyncMsg, setMachineSyncMsg] = useState<string | null>(null);
  const [backupPassphrase, setBackupPassphrase] = useState<string>('');
  const [showImportPassword, setShowImportPassword] = useState<boolean>(false);
  const [backupStatusMsg, setBackupStatusMsg] = useState<string | null>(null);
  const [exportStatusMsg, setExportStatusMsg] = useState<string | null>(null);
  const [generatedRecoveryCode, setGeneratedRecoveryCode] = useState<string>('');
  const [exportingBackup, setExportingBackup] = useState<boolean>(false);
  const [pendingImportFileName, setPendingImportFileName] = useState<string | null>(null);
  const [pendingImportBackup, setPendingImportBackup] = useState<EncryptedZkBackupFile | null>(null);
  const [pastedRecoveryCode, setPastedRecoveryCode] = useState<string>('');
  const [showRecoveryPasteBox, setShowRecoveryPasteBox] = useState<boolean>(false);
  const [unlockingRecoveryBackup, setUnlockingRecoveryBackup] = useState<boolean>(false);
  const [resettingZkKey, setResettingZkKey] = useState<boolean>(false);
  const [confirmingZkKeyReset, setConfirmingZkKeyReset] = useState<boolean>(false);
  const [resetZkKeyStatusMsg, setResetZkKeyStatusMsg] = useState<string | null>(null);
  const [resetZkKeyTxUrl, setResetZkKeyTxUrl] = useState<string | null>(null);
  const [rotatingVault, setRotatingVault] = useState<boolean>(false);
  const [reauthRequired, setReauthRequired] = useState<boolean>(false);
  const [reauthReason, setReauthReason] = useState<string | null>(null);

  const [showMainStudio] = useState(true);
  const [studioView, setStudioView] = useState<'hub' | 'voice' | 'chat' | 'settings'>(initialView);
  const isSettingsView = studioView === 'settings';
  const [sidebarPanelMode, setSidebarPanelMode] = useState<'chats' | 'settings'>(
    initialView === 'settings' ? 'settings' : 'chats'
  );
  const [chatWallpaperEnabled, setChatWallpaperEnabled] = useState<boolean>(() =>
    loadChatWallpaperEnabled()
  );
  const [chatHeaderMenuOpen, setChatHeaderMenuOpen] = useState(false);
  const chatHeaderMenuRef = useRef<HTMLDivElement | null>(null);
  const [lumaVolume, setLumaVolume] = useState<number>(54);

  useEffect(() => {
    setStudioView(initialView);
    if (initialView === 'settings') {
      setSidebarPanelMode('settings');
    }
  }, [initialView]);

  useEffect(() => {
    if (!chatHeaderMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (chatHeaderMenuRef.current?.contains(e.target as Node)) return;
      setChatHeaderMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setChatHeaderMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [chatHeaderMenuOpen]);

  // `/chat/<id>` once the open room has content; `/` while it is still a blank new chat.
  const currentConversationPath = (): string => {
    const id = activeConversationIdRef.current;
    const meta = conversationsRef.current.find((c) => c.id === id);
    const isBlank =
      messagesRef.current.length === 0 && (!meta || isEmptyDraftConversation(meta));
    return isBlank ? '/' : conversationPath(id);
  };

  const navigateView = (target: 'hub' | 'voice' | 'chat' | 'settings', tabOverride?: SettingsTabId) => {
    const resolvedTab = tabOverride || settingsTab;
    if (tabOverride) {
      setSettingsTab(tabOverride);
    }
    setStudioView(target);
    const route =
      target === 'hub' || target === 'chat'
        ? currentConversationPath()
        : target === 'voice'
          ? '/voice'
          : target === 'settings'
            ? `/settings?tab=${encodeURIComponent(resolvedTab)}`
            : '/';
    if (typeof window !== 'undefined') {
      const currentFull = `${window.location.pathname}${window.location.search}`;
      if (currentFull !== route) {
        try {
          window.history.pushState(
            { studioView: target, settingsTab: resolvedTab },
            '',
            route
          );
        } catch {
          router.push(route);
        }
      }
    } else {
      router.push(route);
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = () => {
      const path = window.location.pathname.replace(/\/+$/, '') || '/';
      const routeConversationId = parseConversationPath(path);
      if (routeConversationId) {
        setStudioView('chat');
        setSidebarPanelMode('chats');
        routeNavRef.current.openConversation(routeConversationId);
      } else if (path === '/settings') {
        const params = new URLSearchParams(window.location.search);
        const tab = params.get('tab');
        if (tab && isValidSettingsTab(tab)) {
          setSettingsTab(tab);
        }
        setStudioView('settings');
        setSidebarPanelMode('settings');
      } else if (path === '/chat') {
        setStudioView('chat');
        setSidebarPanelMode('chats');
        routeNavRef.current.openNewChat();
      } else if (path === '/voice') {
        setStudioView('voice');
      } else if (path === '/') {
        setStudioView('hub');
        setSidebarPanelMode('chats');
        routeNavRef.current.openNewChat();
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const openSettings = (tab: SettingsTabId = 'profile', directToDetail = false) => {
    setSettingsTab(tab);
    setSidebarPanelMode('settings');
    setMobileSettingsShowList(!directToDetail);
    navigateView('settings', tab);
  };
  const [activeDrawer, setActiveDrawer] = useState<
    'none' | 'seal' | 'launch' | 'market' | 'wallet' | 'logs'
  >(() =>
    initialStudioSnap?.activeDrawer && isValidDrawerId(initialStudioSnap.activeDrawer)
      ? initialStudioSnap.activeDrawer
      : 'none'
  );
  const [serverStatus, setServerStatus] = useState<ServerStatus | null>(null);
  const [migratingToAes, setMigratingToAes] = useState(false);
  const [migrateAesError, setMigrateAesError] = useState<string | null>(null);
  const [migrateAesSuccess, setMigrateAesSuccess] = useState<string | null>(null);
  const [syncedPolicyId, setSyncedPolicyId] = useState<string>('');
  const [maxBudgetSui, setMaxBudgetSui] = useState<string>('0.5');
  const [signingPolicy, setSigningPolicy] = useState(false);
  const [profileHoldings, setProfileHoldings] = useState<VaultHoldingSummary[]>([]);
  const [profileHoldingsLoading, setProfileHoldingsLoading] = useState(false);
  const [coinPolicies, setCoinPolicies] = useState<CoinPolicySummary[]>(
    () => (initialSettingsSnap?.cachedCoinPolicies as CoinPolicySummary[]) || []
  );
  const [selectedPolicyCoinType, setSelectedPolicyCoinType] = useState<string>(
    () => initialSettingsSnap?.selectedPolicyCoinType || '0x2::sui::SUI'
  );
  const [budgetDraftSui, setBudgetDraftSui] = useState<number>(() =>
    typeof initialSettingsSnap?.budgetDraftSui === 'number' &&
    Number.isFinite(initialSettingsSnap.budgetDraftSui) &&
    initialSettingsSnap.budgetDraftSui > 0
      ? initialSettingsSnap.budgetDraftSui
      : 0.5
  );
  const hasPersistedBudgetDraftRef = useRef<boolean>(
    typeof initialSettingsSnap?.budgetDraftSui === 'number' &&
      Number.isFinite(initialSettingsSnap.budgetDraftSui) &&
      initialSettingsSnap.budgetDraftSui > 0
  );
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
  const [walletTab, setWalletTab] = useState<'send' | 'receive'>(() =>
    initialStudioSnap?.walletTab === 'receive' ? 'receive' : 'send'
  );
  const [agentPortfolio, setAgentPortfolio] = useState<AgentPortfolioData | null>(null);
  const [transferAsset, setTransferAsset] = useState<string>(
    () => initialStudioSnap?.transferAsset || 'SUI'
  );
  const [transferAmount, setTransferAmount] = useState<string>(
    () => initialStudioSnap?.transferAmount || '0.05'
  );
  const [transferRecipient, setTransferRecipient] = useState<string>(
    () => initialStudioSnap?.transferRecipient || ''
  );
  const [enforceTransferSeal, setEnforceTransferSeal] = useState<boolean>(true);
  const [sendingAsset, setSendingAsset] = useState<boolean>(false);
  const [depositAsset, setDepositAsset] = useState<string>(
    () => initialStudioSnap?.depositAsset || 'SUI'
  );
  const [depositAmount, setDepositAmount] = useState<string>(
    () => initialStudioSnap?.depositAmount || '0.1'
  );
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
  const [marketDrawerView, setMarketDrawerView] = useState<'tokens' | 'nfts' | 'curves' | 'solana'>(() =>
    initialStudioSnap?.marketDrawerView && isValidMarketView(initialStudioSnap.marketDrawerView)
      ? initialStudioSnap.marketDrawerView
      : 'tokens'
  );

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
      const dec = inferCoinDecimals(tok.symbol, tok.decimals);
      let rawSum = 0n;
      try {
        rawSum =
          BigInt(tok.balanceRaw || '0') ||
          BigInt(tok.stagedRaw || '0') + BigInt(tok.receivingRaw || '0');
      } catch {
        rawSum = 0n;
      }
      const num = Number(rawSum) / Math.pow(10, dec);
      addCoin({
        symbol: tok.symbol,
        name: tok.name || tok.symbol,
        coinType: tok.coinType,
        decimals: dec,
        numericBalance: num,
        formattedBalance: tok.balanceFormatted || tok.formattedBalance,
        hasHolding: num > 0,
      });
    }

    for (const h of sumVaultHoldingsByCoinType(profileHoldings)) {
      addCoin({
        symbol: h.symbol,
        name: h.name || h.symbol,
        coinType: h.coinType,
        decimals: h.decimals,
        numericBalance: h.numericBalance,
        formattedBalance: h.formattedBalance,
        hasHolding: h.numericBalance > 0,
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
  const [selectedTokenSymbol, setSelectedTokenSymbol] = useState<string>(
    () => initialStudioSnap?.selectedTokenSymbol || ''
  );
  const [chartTab, setChartTab] = useState<'curve' | 'history' | 'agent-api'>('curve');
  const [tradeAmountSui, setTradeAmountSui] = useState<string>('0.05');
  const [tradingAction, setTradingAction] = useState<string | null>(null);
  const [copiedSpec, setCopiedSpec] = useState(false);
  const [onlyMyAddress, setOnlyMyAddress] = useState<boolean>(() =>
    typeof initialStudioSnap?.onlyMyAddress === 'boolean' ? initialStudioSnap.onlyMyAddress : true
  );

  // Step 4: Launch Form State (Hydrated from workspace if draft exists)
  const [tokenSymbol, setTokenSymbol] = useState(() => initialStudioSnap?.tokenSymbol || '');
  const [tokenName, setTokenName] = useState(() => initialStudioSnap?.tokenName || '');
  const [tokenDesc, setTokenDesc] = useState(() => initialStudioSnap?.tokenDesc || '');
  const [logoUrl, setLogoUrl] = useState(() => initialStudioSnap?.logoUrl || '');
  const [fundingAmountSui, setFundingAmountSui] = useState<string>(
    () => initialStudioSnap?.fundingAmountSui || '0.1'
  );
  const [launching, setLaunching] = useState(false);

  // Voice & AI State
  const [aiState, setAiState] = useState<'idle' | 'listening' | 'thinking' | 'speaking'>('idle');
  const [voiceStatus, setVoiceStatus] = useState('Tap the mic button below to speak');
  const [liveTranscript, setLiveTranscript] = useState('');
  const liveTranscriptRef = useRef(liveTranscript);
  liveTranscriptRef.current = liveTranscript;
  const [ttsEnabled, setTtsEnabled] = useState(true);
  const [echoProtectionEnabled, setEchoProtectionEnabled] = useState<boolean>(
    () => initialSettingsSnap?.echoProtectionEnabled !== false
  );
  const [bargeInEnabled, setBargeInEnabled] = useState<boolean>(
    () => initialSettingsSnap?.bargeInEnabled !== false
  );
  const [keepScreenAwake, setKeepScreenAwake] = useState<boolean>(
    () => initialSettingsSnap?.keepScreenAwake !== false
  );
  const marketPrefsDbHydratedRef = useRef<boolean>(false);
  const [marketTickerEnabled, setMarketTickerEnabled] = useState<boolean>(
    () => initialSettingsSnap?.marketTickerEnabled !== false
  );
  const [marketAlertsEnabled, setMarketAlertsEnabled] = useState<boolean>(
    () => initialSettingsSnap?.marketAlertsEnabled !== false
  );
  const onboardingDbHydratedRef = useRef<boolean>(false);
  const [onboardingFlowOpen, setOnboardingFlowOpen] = useState<boolean>(false);
  const [portfolioModalOpen, setPortfolioModalOpen] = useState<boolean>(false);
  const [onboardingInitialStep, setOnboardingInitialStep] = useState<OnboardingStep>('terms');
  const [onboardingCompleted, setOnboardingCompleted] = useState<boolean>(true);
  const [marketUpdateEmailsOptIn, setMarketUpdateEmailsOptIn] = useState<boolean>(true);
  const [cashOnrampWaitlist, setCashOnrampWaitlist] = useState<boolean>(false);
  const [audioPermission, setAudioPermission] = useState<
    'checking' | 'granted' | 'prompt' | 'denied'
  >('checking');
  const [requestingAudio, setRequestingAudio] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [isCompactSettings, setIsCompactSettings] = useState(false);
  const [isNarrowMobile, setIsNarrowMobile] = useState(false);
  const [latestReceipt, setLatestReceipt] = useState<ExecutionReceipt | null>(null);
  const [copiedReceiptField, setCopiedReceiptField] = useState<string>('');
  // Layered Multi-Conversation Threads (Gemini / Claude / ChatGPT sidebar UX)
  // Atomic `{ conversationId, messages }` state makes it structurally impossible for messages
  // from one conversation to bleed into another thread's UI, metadata, or IndexedDB/MemWal room.
  const initialActiveConvId =
    initialConversationsSnap?.activeConversationId ||
    initialStudioSnap?.activeConversationId ||
    MAIN_CONVERSATION_ID;
  const [conversations, setConversations] = useState<ChatConversationMeta[]>(() =>
    initialConversationsSnap && initialConversationsSnap.conversations.length > 0
      ? initialConversationsSnap.conversations
      : [
          createConversationMeta({
            id: MAIN_CONVERSATION_ID,
            title: DEFAULT_CONVERSATION_TITLE,
            titleSource: 'default',
          }),
        ]
  );
  const [activeConversationId, setActiveConversationId] = useState<string>(
    () => initialActiveConvId
  );
  const [deletedConversationIds, setDeletedConversationIds] = useState<string[]>(
    () => initialConversationsSnap?.deletedIds ?? []
  );
  const [threadMessagesState, setThreadMessagesState] = useState<{
    conversationId: string;
    messages: ChatMessage[];
  }>(() => {
    const cachedMsgs = extractMessagesForConversation(initialStudioSnap, initialActiveConvId);
    return {
      conversationId: initialActiveConvId,
      messages: cachedMsgs.length > 0 ? sanitizeHydratedMessages(cachedMsgs) : [],
    };
  });
  const messages =
    threadMessagesState.conversationId === activeConversationId
      ? threadMessagesState.messages
      : EMPTY_CHAT_MESSAGES;
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && window.innerWidth <= 768) {
      // Telegram mobile master-detail stack:
      // Direct /chat/[id] link opens Chat View; home route starts on full-screen Chat List if chats exist
      if (initialConversationId) return false;
      const hasSavedChats = Boolean(
        initialConversationsSnap?.conversations?.some((c) => !isEmptyDraftConversation(c))
      );
      return hasSavedChats;
    }
    if (typeof initialStudioSnap?.sidebarOpen === 'boolean') {
      return initialStudioSnap.sidebarOpen;
    }
    if (typeof window !== 'undefined') {
      return window.innerWidth >= 900;
    }
    return true;
  });
  const [mobileSwipeDragPx, setMobileSwipeDragPx] = useState<number | null>(null);
  const mobileSwipeStateRef = useRef<{
    active: boolean;
    locked: boolean;
    startX: number;
    startY: number;
    startTime: number;
    lastDx: number;
  }>({ active: false, locked: false, startX: 0, startY: 0, startTime: 0, lastDx: 0 });
  const activeConversationIdRef = useRef<string>(activeConversationId);
  activeConversationIdRef.current = activeConversationId;
  const conversationsRef = useRef<ChatConversationMeta[]>(conversations);
  conversationsRef.current = conversations;
  const deletedConversationIdsRef = useRef<string[]>(deletedConversationIds);
  deletedConversationIdsRef.current = deletedConversationIds;
  const conversationSwitchEpochRef = useRef<number>(0);
  const threadMessagesStateRef = useRef(threadMessagesState);
  threadMessagesStateRef.current = threadMessagesState;
  const hydratedConversationsUserKeyRef = useRef<string | null>(null);
  const aiTitledConvIdsRef = useRef<Set<string>>(new Set());
  const lastSyncedConvMetaJsonRef = useRef<string>('');
  const decontaminatedForRoomRef = useRef<string>('');

  const setConversationMessagesAtomic = useCallback(
    (convId: string, nextMessages: ChatMessage[]) => {
      setThreadMessagesState({ conversationId: convId, messages: nextMessages });
    },
    []
  );

  const updateMessagesForConversation = useCallback(
    (convId: string, updater: (prev: ChatMessage[]) => ChatMessage[]) => {
      setThreadMessagesState((prev) => {
        if (prev.conversationId !== convId || activeConversationIdRef.current !== convId) {
          return prev;
        }
        const next = updater(prev.messages);
        return next === prev.messages ? prev : { conversationId: convId, messages: next };
      });
    },
    []
  );
  const [headerRenamingTitle, setHeaderRenamingTitle] = useState<boolean>(false);
  const [headerRenameDraft, setHeaderRenameDraft] = useState<string>('');
  const {
    themePreference,
    themeMode,
    theme: studioTheme,
    setThemePreference,
  } = useStudioTheme();
  const [composerDraftInjection, setComposerDraftInjection] = useState<{
    text: string;
    nonce: number;
  } | null>(null);

  const injectComposerPrompt = useCallback((text: string) => {
    setComposerDraftInjection((prev) => ({ text, nonce: (prev?.nonce || 0) + 1 }));
  }, []);

  // Chat Room Search (Hybrid Local + Server Message DAG Index) & Inline Receipt Expansion
  const headerRowRef = useRef<HTMLDivElement | null>(null);
  const headerLeftBtnsRef = useRef<HTMLDivElement | null>(null);
  const headerTitleRef = useRef<HTMLDivElement | null>(null);
  const headerProfileRef = useRef<HTMLButtonElement | null>(null);
  const stageRef = useRef<SpatialConversationStageHandle | null>(null);
  const archiveWindowCacheRef = useRef<
    Map<string, { focusNodeId: string; messages: ChatMessage[] }>
  >(new Map());
  const archivePrefetchInFlightRef = useRef<Set<string>>(new Set());
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState('');
  const [chatSearchFilter, setChatSearchFilter] = useState<ChatSearchFilter>('all');
  const [chatSearchActiveIdx, setChatSearchActiveIdx] = useState(-1);
  const [chatSearchJumpNonce, setChatSearchJumpNonce] = useState(0);
  const [chatSearchJumpTurnKey, setChatSearchJumpTurnKey] = useState<string | null>(null);
  const [serverSearchHits, setServerSearchHits] = useState<ServerChatSearchHit[]>([]);
  const [serverSearchCounts, setServerSearchCounts] = useState<ChatSearchCategoryCounts | null>(
    null
  );
  const [serverSearchLoading, setServerSearchLoading] = useState(false);
  const [serverSearchReady, setServerSearchReady] = useState(false);
  const [historicalWindowMessages, setHistoricalWindowMessages] = useState<ChatMessage[] | null>(
    null
  );
  const [loadingArchiveWindow, setLoadingArchiveWindow] = useState(false);
  const [isHydratingThread, setIsHydratingThread] = useState(false);
  const [expandedReceiptTurnKeys, setExpandedReceiptTurnKeys] = useState<Record<string, boolean>>(
    {}
  );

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
  const [liveProgressRun, setLiveProgressRun] = useState<LiveWorkerProgressRun | null>(null);
  const seenLiveArtifactIdsRef = useRef<Set<string>>(new Set());
  const isLiveActiveRef = useRef(false);

  const aiStateRef = useRef(aiState);
  aiStateRef.current = aiState;
  const userRecordsHydratedRef = useRef(false);
  const lastHydratedPrincipalRef = useRef('');
  const lastSyncedUserRecordRef = useRef('');
  const persistRetryCountRef = useRef(0);
  const [persistRetryNonce, setPersistRetryNonce] = useState(0);

  useEffect(() => {
    setStudioView(initialView);
  }, [initialView]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const checkViewport = () => {
      const w = window.innerWidth;
      setIsMobile(w <= 768);
      setIsCompactSettings(w <= 840);
      setIsNarrowMobile(w <= 420);
    };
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
        .catch(() => {
          if (mounted) setAudioPermission('prompt');
        });
    } else {
      setAudioPermission('prompt');
    }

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
      if (isAuthRequiredErrorText(undefined, m.text)) return false;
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
      const rawAny = m as Record<string, any>;
      const recTime = normalizeReceiptClock(m.receipts?.[0]?.timestamp);
      let recoveredMs =
        resolveMessageTimestampMs(m.createdAtMs, m.timestamp) ??
        resolveMessageTimestampMs(rawAny.created_at_ms, rawAny.createdAt) ??
        resolveMessageTimestampMs(null, rawAny.created_at);
      if (recoveredMs === null && Array.isArray(m.receipts)) {
        for (const r of m.receipts) {
          const recMs = resolveMessageTimestampMs((r as any)?.createdAtMs, r?.timestamp);
          if (recMs !== null) {
            recoveredMs = recMs;
            break;
          }
        }
      }
      const txOnlyReceipts = Array.isArray(m.receipts)
        ? m.receipts.filter(
            (r) =>
              (Array.isArray(r?.transactions) &&
                r.transactions.some((tx: any) => Boolean(tx?.suiscanUrl || tx?.digest))) ||
              (Array.isArray(r?.objects) &&
                r.objects.some((obj: any) =>
                  Boolean(obj?.suiscanUrl && String(obj.suiscanUrl).includes('solana.com'))
                ))
          )
        : undefined;
      const validCharts = Array.isArray(m.charts)
        ? m.charts.filter((c): c is ChatChartSpecClient => isValidChatChartSpec(c))
        : undefined;
      const validArtStudio =
        m.nftArtStudio &&
        typeof m.nftArtStudio === 'object' &&
        (m.nftArtStudio as any).kind === 'nft_art_studio'
          ? (m.nftArtStudio as NftArtStudioPayloadClient)
          : undefined;
      const validA2uiSurfaces = filterValidA2UISurfaces((m as any).a2uiSurfaces).map((s) => {
        if (!s.autoOpenModal) return s;
        const { autoOpenModal: _ephemeral, ...rest } = s;
        return rest;
      });
      return {
        ...m,
        ...(typeof m.id === 'string' && m.id.trim() ? { id: m.id.trim() } : {}),
        ...(recoveredMs !== null ? { createdAtMs: recoveredMs } : {}),
        timestamp: m.timestamp || recTime,
        receipts: txOnlyReceipts && txOnlyReceipts.length > 0 ? txOnlyReceipts : undefined,
        charts: validCharts && validCharts.length > 0 ? validCharts : undefined,
        nftArtStudio: validArtStudio,
        ...(validA2uiSurfaces.length > 0 ? { a2uiSurfaces: validA2uiSurfaces } : {}),
        animateReveal: false,
      };
    });

    // Backfill paired user <-> agent turn timestamp & createdAtMs when one half of a turn has it
    for (let i = 0; i < normalized.length - 1; i++) {
      const cur = normalized[i]!;
      const next = normalized[i + 1]!;
      if (cur.role === 'user' && next.role === 'agent') {
        if (!cur.timestamp && next.timestamp) {
          cur.timestamp = next.timestamp;
        }
        if (cur.createdAtMs === undefined && typeof next.createdAtMs === 'number') {
          cur.createdAtMs = Math.max(1, next.createdAtMs - 1);
        } else if (next.createdAtMs === undefined && typeof cur.createdAtMs === 'number') {
          next.createdAtMs = cur.createdAtMs + 1;
        }
      }
    }

    // Bounded <=24h sandwich interpolation between two dated anchors (never fabricates "Today")
    const MAX_SANDWICH_SPAN_MS = 24 * 60 * 60 * 1000;
    let scan = 0;
    while (scan < normalized.length) {
      if (typeof normalized[scan]?.createdAtMs === 'number') {
        scan += 1;
        continue;
      }
      const runStart = scan;
      while (scan < normalized.length && typeof normalized[scan]?.createdAtMs !== 'number') {
        scan += 1;
      }
      const runEnd = scan - 1;
      const leftMs =
        runStart > 0 && typeof normalized[runStart - 1]?.createdAtMs === 'number'
          ? (normalized[runStart - 1]!.createdAtMs as number)
          : null;
      const rightMs =
        runEnd + 1 < normalized.length && typeof normalized[runEnd + 1]?.createdAtMs === 'number'
          ? (normalized[runEnd + 1]!.createdAtMs as number)
          : null;
      if (
        leftMs !== null &&
        rightMs !== null &&
        rightMs >= leftMs &&
        rightMs - leftMs <= MAX_SANDWICH_SPAN_MS
      ) {
        const count = runEnd - runStart + 1;
        const span = rightMs - leftMs;
        for (let k = 0; k < count; k++) {
          normalized[runStart + k]!.createdAtMs = Math.round(
            leftMs + (span * (k + 1)) / (count + 1)
          );
        }
      }
    }

    return normalized;
  }

  function mergeClientAndServerMessages(
    serverRaw: unknown,
    localRaw: ChatMessage[]
  ): { merged: ChatMessage[]; serverMatchesMerged: boolean } {
    const serverMsgs = sanitizeHydratedMessages(serverRaw);
    const cleanLocal = sanitizeHydratedMessages(localRaw);
    if (serverMsgs.length === 0) {
      return { merged: cleanLocal, serverMatchesMerged: cleanLocal.length === 0 };
    }
    if (cleanLocal.length === 0) {
      return { merged: serverMsgs, serverMatchesMerged: true };
    }

    const SERVER_MAX_MESSAGES = 600;
    const SAME_TURN_WINDOW_MS = 120_000;
    const sig = (m: ChatMessage) =>
      `${String(m.role || '').toLowerCase()}::${String(m.text || '').trim()}`;
    const serverCopy: ChatMessage[] = serverMsgs.map((m) => ({ ...m }));
    const serverLen = serverCopy.length;
    const matchedIndices = new Set<number>();
    let searchFrom = 0;

    const findMatch = (item: ChatMessage): number => {
      if (item.id) {
        const byId = serverCopy.findIndex((srv, i) => !matchedIndices.has(i) && srv.id === item.id);
        if (byId >= 0) return byId;
      }
      const target = sig(item);
      const canCoalesce = (srv: ChatMessage): boolean => {
        if (sig(srv) !== target) return false;
        // Never coalesce two messages with authentic timestamps more than 2 minutes apart by text alone
        if (
          typeof item.createdAtMs === 'number' &&
          item.createdAtMs > 0 &&
          typeof srv.createdAtMs === 'number' &&
          srv.createdAtMs > 0
        ) {
          if (Math.abs(item.createdAtMs - srv.createdAtMs) > SAME_TURN_WINDOW_MS) {
            return false;
          }
        }
        return true;
      };
      // Monotonic forward scan (never jumping past serverLen on misses!)
      for (let i = searchFrom; i < serverLen; i++) {
        if (!matchedIndices.has(i) && canCoalesce(serverCopy[i]!)) return i;
      }
      // Fallback earlier scan for shifted/truncated legacy slices
      const itemTs = typeof item.timestamp === 'string' ? item.timestamp.trim() : '';
      for (let i = 0; i < searchFrom; i++) {
        if (matchedIndices.has(i)) continue;
        const srv = serverCopy[i]!;
        if (!canCoalesce(srv)) continue;
        if (typeof item.createdAtMs === 'number' && typeof srv.createdAtMs === 'number') {
          if (Math.abs(item.createdAtMs - srv.createdAtMs) <= SAME_TURN_WINDOW_MS) return i;
        } else {
          const srvTs = typeof srv.timestamp === 'string' ? srv.timestamp.trim() : '';
          if (itemTs && srvTs && itemTs === srvTs) return i;
          if (!item.id && !srv.id) return i;
        }
      }
      return -1;
    };

    const unmatched: Array<{
      localPos: number;
      prevMatchedServerIdx: number;
      item: ChatMessage;
    }> = [];
    let firstMatchedLocalPos = -1;
    let firstMatchedServerIdx = -1;
    let lastMatchedLocalPos = -1;
    let lastMatchedServerIdx = -1;

    for (let localPos = 0; localPos < cleanLocal.length; localPos++) {
      const item = cleanLocal[localPos]!;
      const idx = findMatch(item);
      if (idx >= 0) {
        matchedIndices.add(idx);
        const srvTs = serverCopy[idx]!.timestamp;
        const locTs = item.timestamp;
        const preferredTimestamp = hasExplicitCalendarDate(srvTs)
          ? srvTs
          : hasExplicitCalendarDate(locTs)
            ? locTs
            : srvTs || locTs;
        const srvMs =
          typeof serverCopy[idx]!.createdAtMs === 'number' &&
          Number.isFinite(serverCopy[idx]!.createdAtMs) &&
          serverCopy[idx]!.createdAtMs! > 0
            ? serverCopy[idx]!.createdAtMs!
            : null;
        const locMs =
          typeof item.createdAtMs === 'number' &&
          Number.isFinite(item.createdAtMs) &&
          item.createdAtMs > 0
            ? item.createdAtMs
            : null;
        const canonicalMs =
          srvMs !== null && locMs !== null ? Math.min(srvMs, locMs) : (srvMs ?? locMs ?? undefined);
        serverCopy[idx] = {
          ...serverCopy[idx]!,
          id: serverCopy[idx]!.id || item.id,
          ...(canonicalMs !== undefined ? { createdAtMs: canonicalMs } : {}),
          timestamp: preferredTimestamp,
          steps: item.steps?.length ? item.steps : serverCopy[idx]!.steps,
          receipts: item.receipts?.length ? item.receipts : serverCopy[idx]!.receipts,
          charts: item.charts?.length ? item.charts : serverCopy[idx]!.charts,
          nftArtStudio: item.nftArtStudio || serverCopy[idx]!.nftArtStudio,
          a2uiSurfaces: item.a2uiSurfaces?.length
            ? item.a2uiSurfaces
            : serverCopy[idx]!.a2uiSurfaces,
        };
        if (firstMatchedLocalPos < 0) {
          firstMatchedLocalPos = localPos;
          firstMatchedServerIdx = idx;
        }
        // Only advance anchor monotonically forward so an older backfilled message never drags newer days backward
        if (idx >= lastMatchedServerIdx) {
          lastMatchedLocalPos = localPos;
          lastMatchedServerIdx = idx;
        }
        searchFrom = Math.max(searchFrom, idx + 1);
      } else {
        unmatched.push({
          localPos,
          prevMatchedServerIdx: lastMatchedServerIdx,
          item,
        });
      }
    }

    const prependItems: ChatMessage[] = [];
    const insertAfterByIdx = new Map<number, ChatMessage[]>();
    const appendItems: ChatMessage[] = [];
    let maxServerMs = 0;
    for (let i = 0; i < serverLen; i++) {
      const ms = serverCopy[i]!.createdAtMs;
      if (typeof ms === 'number' && Number.isFinite(ms) && ms > maxServerMs) {
        maxServerMs = ms;
      }
    }

    for (const u of unmatched) {
      const itemMs =
        typeof u.item.createdAtMs === 'number' && Number.isFinite(u.item.createdAtMs)
          ? u.item.createdAtMs
          : 0;
      const isStrictlyNewerThanServer = maxServerMs > 0 && itemMs > maxServerMs;
      if (isStrictlyNewerThanServer) {
        appendItems.push(u.item);
      } else if (firstMatchedLocalPos >= 0 && u.localPos < firstMatchedLocalPos) {
        prependItems.push(u.item);
      } else if (
        lastMatchedLocalPos >= 0 &&
        u.localPos < lastMatchedLocalPos &&
        u.prevMatchedServerIdx >= 0
      ) {
        const bucket = insertAfterByIdx.get(u.prevMatchedServerIdx) || [];
        bucket.push(u.item);
        insertAfterByIdx.set(u.prevMatchedServerIdx, bucket);
      } else {
        appendItems.push(u.item);
      }
    }

    appendItems.sort((a, b) => {
      const aMs = typeof a.createdAtMs === 'number' && a.createdAtMs > 0 ? a.createdAtMs : 0;
      const bMs = typeof b.createdAtMs === 'number' && b.createdAtMs > 0 ? b.createdAtMs : 0;
      return aMs - bMs;
    });

    const merged: ChatMessage[] = [...prependItems];
    for (let i = 0; i < serverLen; i++) {
      merged.push(serverCopy[i]!);
      const inserts = insertAfterByIdx.get(i);
      if (inserts) merged.push(...inserts);
    }
    merged.push(...appendItems);

    const collapsed = collapseTurnEchoes(merged) as ChatMessage[];
    // Enforce monotonic chronological ordering across dated messages (with deterministic
    // causal / :u-before-:a / user-before-agent tie-breaking) while keeping undated legacy
    // records anchored beside their original neighbors.
    let runningChronoMs = 0;
    const chronologicallyOrdered = collapsed
      .map((msg, origIdx) => {
        const ms =
          typeof msg.createdAtMs === 'number' && Number.isFinite(msg.createdAtMs) && msg.createdAtMs > 0
            ? msg.createdAtMs
            : 0;
        const sortMs = ms > 0 ? ms : runningChronoMs;
        if (ms > runningChronoMs) runningChronoMs = ms;
        return { msg, origIdx, sortMs };
      })
      .sort((a, b) => {
        if (a.sortMs !== b.sortMs) return a.sortMs - b.sortMs;
        if (a.sortMs > 0) {
          const tie = compareSameTimestampChatOrder(a.msg, b.msg);
          if (tie !== 0) return tie;
        }
        return a.origIdx - b.origIdx;
      })
      .map((entry) => entry.msg);

    merged.length = 0;
    merged.push(...chronologicallyOrdered);

    const serverMatchesMerged =
      merged.length === serverMsgs.length &&
      merged.every(
        (m, idx) =>
          sig(m) === sig(serverMsgs[idx]!) &&
          m.createdAtMs === serverMsgs[idx]!.createdAtMs &&
          Boolean(m.steps?.length) === Boolean(serverMsgs[idx]!.steps?.length) &&
          Boolean(m.receipts?.length) === Boolean(serverMsgs[idx]!.receipts?.length) &&
          Boolean(m.charts?.length) === Boolean(serverMsgs[idx]!.charts?.length) &&
          Boolean(m.nftArtStudio) === Boolean(serverMsgs[idx]!.nftArtStudio) &&
          Boolean(m.a2uiSurfaces?.length) === Boolean(serverMsgs[idx]!.a2uiSurfaces?.length)
      );

    return { merged, serverMatchesMerged };
  }

  const sessionStorageHydratedRef = useRef(false);
  const workspaceUserKey = React.useMemo(
    () => resolveWorkspaceUserKey(authSession),
    [authSession?.gmail, authSession?.iwalletIdentityId, authSession?.passkeyAddress]
  );

  // Bind authenticated principal into per-tab Context Zustand store & drive [userId, sessionId]-keyed TanStack Queries
  useEffect(() => {
    bindSessionPrincipal(workspaceUserKey);
  }, [bindSessionPrincipal, workspaceUserKey]);

  const solanaVault = useSolanaVaultRail({
    userKey: workspaceUserKey || authSession?.gmail || authSession?.iwalletIdentityId || '',
    userKeys: [
      authSession?.gmail,
      authSession?.passkeyAddress,
      authSession?.iwalletIdentityId,
      verifiedIdentityId,
    ],
    passkeyPublicKey: authSession?.passkeyPublicKey || null,
    cluster: chainNetworks.solana,
    enabled: Boolean(authSession),
  });

  useEffect(() => {
    if (solanaVault.exists && Number.isFinite(solanaVault.dailyCapSol) && solanaVault.dailyCapSol > 0) {
      setSolBudgetDraft(solanaVault.dailyCapSol);
    }
    if (solanaVault.exists && Number.isFinite(solanaVault.maxTxSol) && solanaVault.maxTxSol > 0) {
      setSolPerTxDraft(solanaVault.maxTxSol);
    }
    if (solanaVault.ownerAddress) {
      setSolZkRecipient((prev) => prev || solanaVault.ownerAddress || '');
    }
  }, [solanaVault.exists, solanaVault.dailyCapSol, solanaVault.maxTxSol, solanaVault.ownerAddress]);

  const stellarVault = useStellarVaultRail({
    userKey: workspaceUserKey || authSession?.gmail || authSession?.iwalletIdentityId || '',
    userKeys: [
      authSession?.gmail,
      authSession?.passkeyAddress,
      authSession?.iwalletIdentityId,
      verifiedIdentityId,
    ],
    passkeyPublicKey: authSession?.passkeyPublicKey || null,
    network: chainNetworks.stellar || 'testnet',
    enabled: Boolean(authSession),
  });

  useEffect(() => {
    const defaultNative = getStellarNativeSacClient(chainNetworks.stellar || 'testnet');
    if (defaultNative) {
      setSelectedStellarTokenId((prev) => {
        const match = stellarVault.tokens.some((t) => t.contractId === prev);
        return match ? prev : defaultNative;
      });
    }
  }, [chainNetworks.stellar, stellarVault.tokens]);

  useEffect(() => {
    if (
      stellarVault.exists &&
      Number.isFinite(stellarVault.dailyCapXlm) &&
      stellarVault.dailyCapXlm > 0
    ) {
      setStellarBudgetDraft(stellarVault.dailyCapXlm);
    }
    if (
      stellarVault.exists &&
      Number.isFinite(stellarVault.maxTxXlm) &&
      stellarVault.maxTxXlm > 0
    ) {
      setStellarPerTxDraft(stellarVault.maxTxXlm);
    }
    if (stellarVault.ownerAddress) {
      setStellarZkRecipient((prev) => prev || stellarVault.ownerAddress || '');
    }
  }, [
    stellarVault.exists,
    stellarVault.dailyCapXlm,
    stellarVault.maxTxXlm,
    stellarVault.ownerAddress,
  ]);

  const isolatedBalanceQuery = useIsolatedWalletBalanceQuery(
    sessionStoreUserId,
    sessionStoreSessionId,
    verifiedIdentityId
  );
  const isolatedPortfolioQuery = useIsolatedAgentPortfolioQuery(
    sessionStoreUserId,
    sessionStoreSessionId,
    verifiedIdentityId
  );
  const isolatedPoliciesQuery = useIsolatedVaultPoliciesQuery(
    sessionStoreUserId,
    sessionStoreSessionId,
    verifiedIdentityId,
    isSettingsView
  );
  const isolatedPersonaQuery = useIsolatedVoicePersonaQuery(
    sessionStoreUserId,
    sessionStoreSessionId
  );

  useEffect(() => {
    if (isolatedBalanceQuery.data?.onChainVerified) {
      setOnChainIWallet(isolatedBalanceQuery.data);
      setWalletSuiBalance(isolatedBalanceQuery.data.formattedSui);
    }
  }, [isolatedBalanceQuery.data]);

  useEffect(() => {
    if (isolatedPortfolioQuery.data?.ok) {
      setAgentPortfolio(isolatedPortfolioQuery.data);
    }
  }, [isolatedPortfolioQuery.data]);

  useEffect(() => {
    if (isolatedPoliciesQuery.data) {
      if (Array.isArray(isolatedPoliciesQuery.data.holdings)) {
        setProfileHoldings(isolatedPoliciesQuery.data.holdings);
      }
      if (Array.isArray(isolatedPoliciesQuery.data.coinPolicies)) {
        setCoinPolicies(isolatedPoliciesQuery.data.coinPolicies);
      }
      if (Array.isArray(isolatedPoliciesQuery.data.trustedRecipients)) {
        setTrustedRecipients(isolatedPoliciesQuery.data.trustedRecipients);
      }
      if (isolatedPoliciesQuery.data.gasStationAddress) {
        setPlatformGasStationAddr(isolatedPoliciesQuery.data.gasStationAddress);
      }
    }
  }, [isolatedPoliciesQuery.data]);

  useEffect(() => {
    const raw = isolatedPersonaQuery.data as
      | {
          persona?: Record<string, any> | null;
          voiceSettings?: Record<string, any> | null;
          voiceName?: string;
          gender?: string;
          dictionStyle?: string;
          diction?: string;
          accentLocale?: string;
          customPersona?: string;
        }
      | null
      | undefined;
    if (!raw || voiceSaveSeqRef.current > 0) return;
    const p = raw.persona ?? (raw.voiceName ? raw : null);
    if (p && p.voiceName) {
      voiceDbHydratedRef.current = true;
      const resolvedDiction = (p.dictionStyle || p.diction || 'conversational') as DictionStyleChoice;
      const resolvedAccent = (p.accentLocale || 'en-US') as AccentLocaleChoice;
      const resolvedCustom = String(p.customPersona || '');
      const resolvedGender = p.gender === 'masculine' ? 'masculine' : 'feminine';
      setVoicePersona((prev) =>
        prev.voiceName === p.voiceName &&
        prev.gender === resolvedGender &&
        prev.diction === resolvedDiction &&
        prev.accentLocale === resolvedAccent &&
        prev.customPersona === resolvedCustom
          ? prev
          : {
              gender: resolvedGender,
              voiceName: p.voiceName as UserVoicePersonaClient['voiceName'],
              diction: resolvedDiction,
              accentLocale: resolvedAccent,
              customPersona: resolvedCustom,
            }
      );
    }
    const vs = raw.voiceSettings;
    if (vs && typeof vs === 'object') {
      voiceDbHydratedRef.current = true;
      if (typeof vs.echoProtectionEnabled === 'boolean') {
        setEchoProtectionEnabled(vs.echoProtectionEnabled);
      }
      if (typeof vs.bargeInEnabled === 'boolean') {
        setBargeInEnabled(vs.bargeInEnabled);
      }
      if (typeof vs.keepScreenAwake === 'boolean') {
        setKeepScreenAwake(vs.keepScreenAwake);
      }
    }
  }, [isolatedPersonaQuery.data]);

  const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (draftSaveTimerRef.current) {
        clearTimeout(draftSaveTimerRef.current);
        draftSaveTimerRef.current = null;
      }
    };
  }, []);

  const settingsScrollSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestSettingsScrollTopRef = useRef<number>(0);

  const handleSettingsScroll = useCallback(
    (scrollTop: number) => {
      latestSettingsScrollTopRef.current = scrollTop;
      if (typeof window === 'undefined' || !workspaceUserKey) return;
      if (settingsScrollSaveTimerRef.current) return;
      settingsScrollSaveTimerRef.current = setTimeout(() => {
        settingsScrollSaveTimerRef.current = null;
        saveSettingsScrollTop(workspaceUserKey, latestSettingsScrollTopRef.current);
      }, 250);
    },
    [workspaceUserKey]
  );

  useEffect(() => {
    return () => {
      if (settingsScrollSaveTimerRef.current) {
        clearTimeout(settingsScrollSaveTimerRef.current);
        settingsScrollSaveTimerRef.current = null;
      }
    };
  }, []);

  const handleComposerDraftChange = useCallback(
    (draft: string) => {
      composerDraftRef.current = draft;
      if (typeof window === 'undefined' || !workspaceUserKey) return;
      if (draftSaveTimerRef.current) {
        clearTimeout(draftSaveTimerRef.current);
        draftSaveTimerRef.current = null;
      }
      if (!draft) {
        setComposerDraft('');
        saveComposerDraft(workspaceUserKey, '');
        if (activeConversationIdRef.current) {
          saveThreadComposerDraft(workspaceUserKey, activeConversationIdRef.current, '');
        }
        patchStudioStore({ composerDraft: '' });
        return;
      }
      draftSaveTimerRef.current = setTimeout(() => {
        draftSaveTimerRef.current = null;
        saveComposerDraft(workspaceUserKey, composerDraftRef.current);
        if (activeConversationIdRef.current) {
          saveThreadComposerDraft(
            workspaceUserKey,
            activeConversationIdRef.current,
            composerDraftRef.current
          );
        }
      }, 350);
    },
    [workspaceUserKey, patchStudioStore]
  );

  const flushAllWorkspaceState = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (draftSaveTimerRef.current) {
      clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    const latestDraft = composerDraftRef.current || '';
    const currentActiveConvId = activeConversationIdRef.current;
    try {
      if (latestDraft.trim()) {
        window.sessionStorage.setItem(
          'iwallet:update_preserved_draft_v1',
          JSON.stringify({
            userKey: workspaceUserKey || '',
            conversationId: currentActiveConvId || '',
            draft: latestDraft,
            savedAt: Date.now(),
          })
        );
      } else {
        window.sessionStorage.removeItem('iwallet:update_preserved_draft_v1');
      }
    } catch {
      // ignore storage quota issues
    }
    if (!workspaceUserKey) return;
    saveComposerDraft(workspaceUserKey, latestDraft);
    if (currentActiveConvId) {
      saveThreadComposerDraft(workspaceUserKey, currentActiveConvId, latestDraft);
    }
    const { conversationId: msgsConvId, messages: stateMsgs } = threadMessagesStateRef.current;
    const messagesMatchActive = msgsConvId === currentActiveConvId;
    const serializableMessages = messagesMatchActive
      ? stateMsgs.map(
          ({ animateReveal: _anim, fromLiveTool: _live, pendingZkIntentId: _zkId, ...rest }) => rest
        )
      : [];
    saveStudioWorkspace(workspaceUserKey, {
      ...(messagesMatchActive
        ? {
            messages: serializableMessages as Array<Record<string, any>>,
            messagesConversationId: msgsConvId,
          }
        : {}),
      composerDraft: latestDraft,
      activeConversationId: currentActiveConvId,
      sidebarOpen,
      activeDrawer,
      marketDrawerView,
      selectedTokenSymbol,
      onlyMyAddress,
      walletTab,
      transferAsset,
      transferAmount,
      transferRecipient,
      depositAsset,
      depositAmount,
      tokenSymbol,
      tokenName,
      tokenDesc,
      logoUrl,
      fundingAmountSui,
      pendingConfirmation,
    });
    saveSettingsWorkspace(workspaceUserKey, {
      settingsTab,
      voicePersona,
      chainNetworks,
      selectedPolicyCoinType,
      budgetDraftSui,
      lumaVolume,
      ttsEnabled,
      echoProtectionEnabled,
      bargeInEnabled,
      keepScreenAwake,
      marketTickerEnabled,
      marketAlertsEnabled,
      autoProveInBrowser: true,
      scrollTop: settingsMainRef.current?.scrollTop ?? 0,
      cachedCoinPolicies: coinPolicies as unknown as Array<Record<string, any>>,
    });
  }, [
    workspaceUserKey,
    messages,
    sidebarOpen,
    activeDrawer,
    marketDrawerView,
    selectedTokenSymbol,
    onlyMyAddress,
    walletTab,
    transferAsset,
    transferAmount,
    transferRecipient,
    depositAsset,
    depositAmount,
    tokenSymbol,
    tokenName,
    tokenDesc,
    logoUrl,
    fundingAmountSui,
    pendingConfirmation,
    settingsTab,
    voicePersona,
    chainNetworks,
    selectedPolicyCoinType,
    budgetDraftSui,
    lumaVolume,
    ttsEnabled,
    echoProtectionEnabled,
    bargeInEnabled,
    keepScreenAwake,
    marketTickerEnabled,
    marketAlertsEnabled,
    coinPolicies,
  ]);

  // Hydrate per-user Studio & Settings workspace snapshots whenever user identity resolves
  useEffect(() => {
    if (typeof window === 'undefined' || !authChecked || !authSession || !workspaceUserKey) return;
    if (hydratedWorkspaceKeyRef.current === workspaceUserKey) return;
    hydratedWorkspaceKeyRef.current = workspaceUserKey;

    const savedStudio = loadStudioWorkspace(workspaceUserKey);
    const savedSettings = loadSettingsWorkspace(workspaceUserKey);

    if (savedSettings) {
      const urlTab = readSettingsTabFromUrl();
      if (urlTab) {
        setSettingsTab(urlTab);
      } else if (savedSettings.settingsTab && isValidSettingsTab(savedSettings.settingsTab)) {
        setSettingsTab(savedSettings.settingsTab);
      }
      if (!voiceDbHydratedRef.current && savedSettings.voicePersona?.voiceName) {
        setVoicePersona({
          gender: savedSettings.voicePersona.gender === 'masculine' ? 'masculine' : 'feminine',
          voiceName:
            savedSettings.voicePersona.voiceName as UserVoicePersonaClient['voiceName'],
          diction: (savedSettings.voicePersona.diction as DictionStyleChoice) || 'conversational',
          accentLocale: (savedSettings.voicePersona.accentLocale as AccentLocaleChoice) || 'en-US',
          customPersona: savedSettings.voicePersona.customPersona || '',
        });
      }
      if (!chainNetworksDbHydratedRef.current && savedSettings.chainNetworks) {
        setChainNetworks({
          sui: savedSettings.chainNetworks.sui || 'testnet',
          solana: savedSettings.chainNetworks.solana || 'devnet',
          stellar: savedSettings.chainNetworks.stellar || 'testnet',
        });
      }
      if (savedSettings.selectedPolicyCoinType) {
        setSelectedPolicyCoinType(savedSettings.selectedPolicyCoinType);
      }
      if (
        typeof savedSettings.budgetDraftSui === 'number' &&
        Number.isFinite(savedSettings.budgetDraftSui) &&
        savedSettings.budgetDraftSui > 0
      ) {
        hasPersistedBudgetDraftRef.current = true;
        setBudgetDraftSui(savedSettings.budgetDraftSui);
      }
      if (typeof savedSettings.lumaVolume === 'number') setLumaVolume(savedSettings.lumaVolume);
      if (typeof savedSettings.ttsEnabled === 'boolean') setTtsEnabled(savedSettings.ttsEnabled);
      if (!voiceDbHydratedRef.current && typeof savedSettings.echoProtectionEnabled === 'boolean') {
        setEchoProtectionEnabled(savedSettings.echoProtectionEnabled);
      }
      if (!voiceDbHydratedRef.current && typeof savedSettings.bargeInEnabled === 'boolean') {
        setBargeInEnabled(savedSettings.bargeInEnabled);
      }
      if (!voiceDbHydratedRef.current && typeof savedSettings.keepScreenAwake === 'boolean') {
        setKeepScreenAwake(savedSettings.keepScreenAwake);
      }
      if (!marketPrefsDbHydratedRef.current && typeof savedSettings.marketTickerEnabled === 'boolean') {
        const railMigratedKey = workspaceUserKey
          ? `iwallet:live_wire_rail_v1:${workspaceUserKey}`
          : 'iwallet:live_wire_rail_v1';
        const migrated =
          typeof window !== 'undefined' && window.localStorage.getItem(railMigratedKey) === '1';
        if (!savedSettings.marketTickerEnabled && !migrated) {
          setMarketTickerEnabled(true);
          if (workspaceUserKey) {
            saveSettingsWorkspace(workspaceUserKey, { marketTickerEnabled: true });
          }
          if (!authSession && typeof window !== 'undefined') {
            window.localStorage.setItem(railMigratedKey, '1');
          }
        } else {
          setMarketTickerEnabled(savedSettings.marketTickerEnabled);
        }
      }
      if (!marketPrefsDbHydratedRef.current && typeof savedSettings.marketAlertsEnabled === 'boolean') {
        setMarketAlertsEnabled(savedSettings.marketAlertsEnabled);
      }
      if (
        Array.isArray(savedSettings.cachedCoinPolicies) &&
        savedSettings.cachedCoinPolicies.length > 0
      ) {
        setCoinPolicies((prev) =>
          prev.length > 0 ? prev : (savedSettings.cachedCoinPolicies as CoinPolicySummary[])
        );
      }
    }

    if (savedStudio) {
      if (typeof savedStudio.composerDraft === 'string' && !composerDraftRef.current) {
        composerDraftRef.current = savedStudio.composerDraft;
        setComposerDraft(savedStudio.composerDraft);
      }
      if (typeof window !== 'undefined' && window.innerWidth > 768) {
        if (typeof savedStudio.sidebarOpen === 'boolean') {
          setSidebarOpen(savedStudio.sidebarOpen);
        } else if (window.innerWidth >= 900) {
          setSidebarOpen(true);
        }
      }
      if (savedStudio.activeDrawer && isValidDrawerId(savedStudio.activeDrawer)) {
        setActiveDrawer(savedStudio.activeDrawer);
      }
      if (savedStudio.marketDrawerView && isValidMarketView(savedStudio.marketDrawerView)) {
        setMarketDrawerView(savedStudio.marketDrawerView);
      }
      if (savedStudio.selectedTokenSymbol) {
        setSelectedTokenSymbol(savedStudio.selectedTokenSymbol);
      }
      if (typeof savedStudio.onlyMyAddress === 'boolean') {
        setOnlyMyAddress(savedStudio.onlyMyAddress);
      }
      if (savedStudio.walletTab === 'send' || savedStudio.walletTab === 'receive') {
        setWalletTab(savedStudio.walletTab);
      }
      if (savedStudio.transferAsset) setTransferAsset(savedStudio.transferAsset);
      if (savedStudio.transferAmount) setTransferAmount(savedStudio.transferAmount);
      if (typeof savedStudio.transferRecipient === 'string') {
        setTransferRecipient(savedStudio.transferRecipient);
      }
      if (savedStudio.depositAsset) setDepositAsset(savedStudio.depositAsset);
      if (savedStudio.depositAmount) setDepositAmount(savedStudio.depositAmount);
      if (savedStudio.tokenSymbol) setTokenSymbol(savedStudio.tokenSymbol);
      if (savedStudio.tokenName) setTokenName(savedStudio.tokenName);
      if (savedStudio.tokenDesc) setTokenDesc(savedStudio.tokenDesc);
      if (savedStudio.logoUrl) setLogoUrl(savedStudio.logoUrl);
      if (savedStudio.fundingAmountSui) setFundingAmountSui(savedStudio.fundingAmountSui);
      if (savedStudio.pendingConfirmation?.domain) {
        setPendingConfirmation((prev) => prev || (savedStudio.pendingConfirmation as any));
      }
      const activeConvForStudio = activeConversationIdRef.current;
      const scopedStudioMsgs = extractMessagesForConversation(savedStudio, activeConvForStudio);
      if (scopedStudioMsgs.length > 0) {
        const cleanedLocal = sanitizeHydratedMessages(scopedStudioMsgs);
        if (cleanedLocal.length > 0) {
          updateMessagesForConversation(activeConvForStudio, (prev) =>
            prev.length > 0 ? prev : cleanedLocal
          );
        }
      }
    } else if (typeof window !== 'undefined' && window.innerWidth >= 900) {
      setSidebarOpen(true);
    }
  }, [authChecked, authSession, workspaceUserKey]);

  // Hydrate & persist unexpired pending ZK intents per user across Studio <-> Settings routes
  useEffect(() => {
    if (typeof window === 'undefined' || !authChecked || !authSession || !workspaceUserKey) return;
    if (pendingIntentsHydratedKeyRef.current !== workspaceUserKey) {
      pendingIntentsHydratedKeyRef.current = workspaceUserKey;
      const restored = loadPendingZkIntentsSession<PendingZkIntentClient>(workspaceUserKey);
      if (restored.length > 0) {
        enqueuePendingZkIntents(restored);
      }
      return;
    }
    savePendingZkIntentsSession(workspaceUserKey, pendingZkIntents);
  }, [authChecked, authSession, workspaceUserKey, pendingZkIntents]);

  // Keep `/settings?tab=<tab>` URL & scroll position synchronized and persisted
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (isSettingsView) {
      syncSettingsTabToUrl(settingsTab);
    }
  }, [isSettingsView, settingsTab]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      const urlTab = readSettingsTabFromUrl();
      if (urlTab) setSettingsTab(urlTab);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (!isSettingsView || typeof window === 'undefined') return;
    const savedTop =
      loadSettingsScrollTop(workspaceUserKey) ?? loadSettingsWorkspace(workspaceUserKey)?.scrollTop;
    if (typeof savedTop === 'number' && savedTop > 0 && settingsMainRef.current) {
      requestAnimationFrame(() => {
        if (settingsMainRef.current) {
          settingsMainRef.current.scrollTop = savedTop;
        }
      });
    }
  }, [isSettingsView, workspaceUserKey]);

  // Debounced auto-save of Studio & Settings state + synchronous flush before unload/refresh
  useEffect(() => {
    if (typeof window === 'undefined' || !authChecked || !authSession) return;
    const timer = window.setTimeout(() => {
      flushAllWorkspaceState();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [authChecked, authSession, flushAllWorkspaceState]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onFlush = () => {
      flushAllWorkspaceState();
    };
    window.addEventListener('beforeunload', onFlush);
    window.addEventListener('pagehide', onFlush);
    return () => {
      window.removeEventListener('beforeunload', onFlush);
      window.removeEventListener('pagehide', onFlush);
    };
  }, [flushAllWorkspaceState]);

  useEffect(() => {
    if (typeof window === 'undefined' || !authChecked || !authSession || !workspaceUserKey) return;
    patchStudioStore({
      composerDraft: composerDraftRef.current,
      activeConversationId,
      sidebarOpen,
      activeDrawer,
      marketDrawerView,
      selectedTokenSymbol,
      onlyMyAddress,
      walletTab,
    });
    patchSettingsStore({
      settingsTab,
      selectedPolicyCoinType,
      lumaVolume,
      ttsEnabled,
      echoProtectionEnabled,
      bargeInEnabled,
      keepScreenAwake,
      marketTickerEnabled,
      marketAlertsEnabled,
      autoProveInBrowser: true,
    });
    if (sessionStorageHydratedRef.current) return;
    try {
      // Purge legacy unscoped sessionStorage keys so multi-account tabs never share transcripts
      sessionStorage.removeItem('iwallet_latest_receipt');
      sessionStorage.removeItem('iwallet_messages');
      sessionStorage.removeItem('iwallet_luma_volume');
      setLatestReceipt(null);
      const savedStudioForMsgs = loadStudioWorkspace(workspaceUserKey);
      const activeConvForSession = activeConversationIdRef.current;
      const savedMsgs = extractMessagesForConversation(savedStudioForMsgs, activeConvForSession);
      if (savedMsgs.length > 0) {
        const cleaned = sanitizeHydratedMessages(savedMsgs);
        if (cleaned.length > 0) {
          updateMessagesForConversation(activeConvForSession, (prev) =>
            prev.length > 0 ? prev : cleaned
          );
        }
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
  }, [
    authChecked,
    authSession,
    workspaceUserKey,
    activeConversationId,
    sidebarOpen,
    activeDrawer,
    marketDrawerView,
    selectedTokenSymbol,
    onlyMyAddress,
    walletTab,
    settingsTab,
    selectedPolicyCoinType,
    lumaVolume,
    ttsEnabled,
    echoProtectionEnabled,
    bargeInEnabled,
    keepScreenAwake,
    patchStudioStore,
    patchSettingsStore,
  ]);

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

  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;
  const syncingUserRecordsRef = useRef(false);
  const syncUserRecordsQueuedRef = useRef(false);

  const latestRecordStateRef = useRef({
    effectiveUserAddress: effectiveUserAddress || '',
    verifiedPasskeyOwner: verifiedPasskeyOwner || '',
    effectiveGmail: effectiveGmail || '',
    hasVerifiedPasskey,
    iwalletAgentName: authSession?.iwalletAgentName || '',
    iwalletSuinsName: authSession?.iwalletSuinsName || '',
    agentCallName: authSession?.agentCallName || '',
    agentPronunciation: authSession?.agentPronunciation || '',
    gasStationTxDigest: authSession?.gasStationTxDigest || '',
    syncedPolicyId: syncedPolicyId || '',
    maxBudgetSui: maxBudgetSui || '0.5',
  });
  latestRecordStateRef.current = {
    effectiveUserAddress: effectiveUserAddress || '',
    verifiedPasskeyOwner: verifiedPasskeyOwner || '',
    effectiveGmail: effectiveGmail || '',
    hasVerifiedPasskey,
    iwalletAgentName: authSession?.iwalletAgentName || '',
    iwalletSuinsName: authSession?.iwalletSuinsName || '',
    agentCallName: authSession?.agentCallName || '',
    agentPronunciation: authSession?.agentPronunciation || '',
    gasStationTxDigest: authSession?.gasStationTxDigest || '',
    syncedPolicyId: syncedPolicyId || '',
    maxBudgetSui: maxBudgetSui || '0.5',
  };

  const [canonicalServerRoomKey, setCanonicalServerRoomKey] = useState<string>('');
  const previousBaseRoomKeysRef = useRef<Set<string>>(new Set());
  const durableReconciledForRoomRef = useRef<string>('');
  const dirtySyncRoomsRef = useRef<Set<string>>(new Set());
  const memWalPullInFlightRef = useRef<boolean>(false);
  const memWalPullQueuedAgainRef = useRef<boolean>(false);
  const memWalPushInFlightRef = useRef<boolean>(false);
  const memWalPushQueuedAgainRef = useRef<boolean>(false);
  const memWalPushRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const memWalPushRetryCountRef = useRef<number>(0);

  const fallbackLocalChatRoomKey = React.useMemo(
    () =>
      resolveLocalRoomKey({
        userAddress: verifiedPasskeyOwner || authSession?.passkeyAddress || null,
        vaultId: effectiveUserAddress,
        gmail: effectiveGmail,
      }),
    [verifiedPasskeyOwner, authSession?.passkeyAddress, effectiveUserAddress, effectiveGmail]
  );

  const baseLocalChatRoomKey = React.useMemo(
    () => (canonicalServerRoomKey || fallbackLocalChatRoomKey || '').trim().toLowerCase(),
    [canonicalServerRoomKey, fallbackLocalChatRoomKey]
  );
  const baseLocalChatRoomKeyRef = useRef<string>(baseLocalChatRoomKey);
  baseLocalChatRoomKeyRef.current = baseLocalChatRoomKey;

  const localChatRoomKey = React.useMemo(
    () => resolveThreadRoomKey(baseLocalChatRoomKey, activeConversationId),
    [baseLocalChatRoomKey, activeConversationId]
  );
  const localChatRoomKeyRef = useRef<string>(localChatRoomKey);
  localChatRoomKeyRef.current = localChatRoomKey;

  const flushPendingChatSync = useCallback(
    async (extraRooms?: string[], opts?: { keepalive?: boolean }) => {
      if (typeof window === 'undefined' || reauthRequired) return;
      const curBase = baseLocalChatRoomKeyRef.current;
      const curActive = localChatRoomKeyRef.current;
      if (extraRooms) {
        for (const r of extraRooms) {
          const clean = String(r || '').trim().toLowerCase();
          if (clean) dirtySyncRoomsRef.current.add(clean);
        }
      }
      if (curActive) dirtySyncRoomsRef.current.add(curActive);
      if (curBase) dirtySyncRoomsRef.current.add(curBase);

      if (memWalPushInFlightRef.current) {
        memWalPushQueuedAgainRef.current = true;
        return;
      }

      memWalPushInFlightRef.current = true;
      const engine = getLocalChatDagEngine();
      let anyFailure = false;

      try {
        do {
          memWalPushQueuedAgainRef.current = false;
          const roomsToCheck = Array.from(dirtySyncRoomsRef.current);
          dirtySyncRoomsRef.current.clear();

          for (const roomKey of roomsToCheck) {
            if (!roomKey) continue;
            const batches = await engine.buildPendingMemWalSegments(roomKey);
            if (batches.length === 0) continue;

            for (let i = 0; i < batches.length; i += 8) {
              const chunk = batches.slice(i, i + 8);
              const pushed = await pushChatDagSegmentsToMemWal({
                segments: chunk.map((b) => b.segment),
                keepalive: opts?.keepalive,
              });
              if (pushed?.ok) {
                const serverBase = (pushed.canonicalRoomKey || '').trim().toLowerCase();
                if (serverBase && serverBase !== baseLocalChatRoomKeyRef.current) {
                  setCanonicalServerRoomKey(serverBase);
                }
                const acceptedIds = new Set(
                  (pushed.acceptedSegments || []).map((a) => a.segmentId)
                );
                const resolvedBaseForMeta = serverBase || baseLocalChatRoomKeyRef.current;
                for (const batch of chunk) {
                  if (acceptedIds.size === 0 || acceptedIds.has(batch.segment.segmentId)) {
                    await engine.ackMemWalSegmentBatch({
                      roomKey,
                      jobIds: batch.jobIds,
                      segmentId: batch.segment.segmentId,
                      markDurableReconciled: Boolean(pushed.durable),
                    });
                    if (resolvedBaseForMeta && resolvedBaseForMeta !== roomKey) {
                      const baseMeta = await engine.getSyncMeta(resolvedBaseForMeta);
                      const nextSynced = Array.from(
                        new Set([...baseMeta.syncedSegmentIds, batch.segment.segmentId])
                      ).slice(-4000);
                      await engine.updateSyncMeta(resolvedBaseForMeta, {
                        syncedSegmentIds: nextSynced,
                        lastMemWalPushAtMs: Date.now(),
                      });
                    }
                  }
                }
                memWalPushRetryCountRef.current = 0;
                if (memWalPushRetryTimerRef.current) {
                  clearTimeout(memWalPushRetryTimerRef.current);
                  memWalPushRetryTimerRef.current = null;
                }
              } else {
                anyFailure = true;
                dirtySyncRoomsRef.current.add(roomKey);
                break;
              }
            }
          }
        } while (memWalPushQueuedAgainRef.current && !anyFailure);
      } catch {
        anyFailure = true;
      } finally {
        memWalPushInFlightRef.current = false;
        if (anyFailure && !opts?.keepalive && memWalPushRetryCountRef.current < 4) {
          memWalPushRetryCountRef.current += 1;
          const backoffMs = Math.min(25_000, 3_000 * Math.pow(2, memWalPushRetryCountRef.current - 1));
          if (memWalPushRetryTimerRef.current) {
            clearTimeout(memWalPushRetryTimerRef.current);
          }
          memWalPushRetryTimerRef.current = setTimeout(() => {
            memWalPushRetryTimerRef.current = null;
            void flushPendingChatSync();
          }, backoffMs);
        }
      }
    },
    [reauthRequired]
  );

  // Migrate any local IndexedDB rooms created under a pre-hydration alias (e.g. gmail:... or vaultId)
  // into the canonical baseLocalChatRoomKey so messages are never stranded across boot transitions.
  useEffect(() => {
    if (typeof window === 'undefined' || !baseLocalChatRoomKey) return;
    const prevAliases = new Set<string>(previousBaseRoomKeysRef.current);
    if (fallbackLocalChatRoomKey && fallbackLocalChatRoomKey !== baseLocalChatRoomKey) {
      prevAliases.add(fallbackLocalChatRoomKey.trim().toLowerCase());
    }
    if (effectiveGmail) {
      const gmailRoom = `gmail:${effectiveGmail.trim().toLowerCase()}`;
      if (gmailRoom !== baseLocalChatRoomKey) prevAliases.add(gmailRoom);
    }
    if (effectiveUserAddress && effectiveUserAddress.trim().toLowerCase() !== baseLocalChatRoomKey) {
      prevAliases.add(effectiveUserAddress.trim().toLowerCase());
    }
    if (
      authSession?.iwalletIdentityId &&
      authSession.iwalletIdentityId.trim().toLowerCase() !== baseLocalChatRoomKey
    ) {
      prevAliases.add(authSession.iwalletIdentityId.trim().toLowerCase());
    }
    if (
      authSession?.passkeyAddress &&
      authSession.passkeyAddress.trim().toLowerCase() !== baseLocalChatRoomKey
    ) {
      prevAliases.add(authSession.passkeyAddress.trim().toLowerCase());
    }
    previousBaseRoomKeysRef.current.add(baseLocalChatRoomKey);

    if (prevAliases.size === 0) return;
    let cancelled = false;
    void (async () => {
      const engine = getLocalChatDagEngine();
      const allRooms = await engine.listAllRoomKeys().catch(() => [] as string[]);
      if (cancelled || allRooms.length === 0) return;
      const migratedTargets: string[] = [];
      for (const aliasBase of prevAliases) {
        if (!aliasBase || aliasBase === baseLocalChatRoomKey) continue;
        const threadPrefix = `${aliasBase}::thread::`;
        for (const existingRoom of allRooms) {
          const cleanRoom = existingRoom.trim().toLowerCase();
          if (cleanRoom === aliasBase) {
            const res = await engine.migrateRoomAlias(cleanRoom, baseLocalChatRoomKey).catch(() => ({ migratedNodes: 0 }));
            if (res.migratedNodes > 0) migratedTargets.push(baseLocalChatRoomKey);
          } else if (cleanRoom.startsWith(threadPrefix)) {
            const suffix = cleanRoom.slice(threadPrefix.length);
            const targetThread = resolveThreadRoomKey(baseLocalChatRoomKey, suffix);
            if (targetThread && targetThread !== cleanRoom) {
              const res = await engine.migrateRoomAlias(cleanRoom, targetThread).catch(() => ({ migratedNodes: 0 }));
              if (res.migratedNodes > 0) migratedTargets.push(targetThread);
            }
          }
        }
      }
      if (!cancelled && migratedTargets.length > 0) {
        void flushPendingChatSync(migratedTargets);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    baseLocalChatRoomKey,
    fallbackLocalChatRoomKey,
    effectiveGmail,
    effectiveUserAddress,
    authSession?.iwalletIdentityId,
    authSession?.passkeyAddress,
    flushPendingChatSync,
  ]);

  const activeConversationMeta = React.useMemo(
    () =>
      conversations.find((c) => c.id === activeConversationId) ||
      conversations[0] ||
      createConversationMeta({ id: MAIN_CONVERSATION_ID, title: DEFAULT_CONVERSATION_TITLE }),
    [conversations, activeConversationId]
  );

  // Hydrate per-user conversation list immediately from localStorage when user resolves
  useEffect(() => {
    if (typeof window === 'undefined' || !authChecked || !authSession || !workspaceUserKey) return;
    if (hydratedConversationsUserKeyRef.current === workspaceUserKey) return;
    hydratedConversationsUserKeyRef.current = workspaceUserKey;

    const stored = loadConversationState(workspaceUserKey);
    // The URL decides which chat room opens: `/chat/<id>` -> that room, `/` -> a new chat room.
    const routeEntry = routeEntryRef.current;
    const entryStartsNewChat = routeEntry.view === 'hub' || routeEntry.view === 'chat';
    const applyRouteUrlFix = (redirectHome: boolean) => {
      if (redirectHome) writeStudioUrl('/', 'replace');
      else if (!routeEntry.conversationId && routeEntry.view === 'chat') writeStudioUrl('/', 'replace');
    };
    if (stored && stored.conversations.length > 0) {
      const routed = resolveRouteConversation(stored, {
        routeConversationId: routeEntry.conversationId,
        startNewChat: entryStartsNewChat && !routeEntry.conversationId,
      });
      applyRouteUrlFix(routed.redirectHome);
      setConversations(routed.conversations);
      setDeletedConversationIds(stored.deletedIds);
      const nextActive = routed.activeConversationId;
      const changedThread = nextActive !== activeConversationIdRef.current;
      if (changedThread) {
        conversationSwitchEpochRef.current += 1;
      }
      activeConversationIdRef.current = nextActive;
      setActiveConversationId(nextActive);
      let preservedUpdateDraft = '';
      try {
        const rawBridge = window.sessionStorage.getItem('iwallet:update_preserved_draft_v1');
        if (rawBridge) {
          const parsedBridge = JSON.parse(rawBridge);
          if (
            parsedBridge &&
            typeof parsedBridge.draft === 'string' &&
            parsedBridge.draft.trim() &&
            Date.now() - Number(parsedBridge.savedAt || 0) <= 120_000 &&
            (!parsedBridge.userKey || parsedBridge.userKey === workspaceUserKey)
          ) {
            preservedUpdateDraft = parsedBridge.draft;
          }
          window.sessionStorage.removeItem('iwallet:update_preserved_draft_v1');
        }
      } catch {
        // ignore
      }
      const savedDraft =
        preservedUpdateDraft || loadThreadComposerDraft(workspaceUserKey, nextActive);
      if (savedDraft) {
        if (!composerDraftRef.current || preservedUpdateDraft) {
          composerDraftRef.current = savedDraft;
        }
        setComposerDraft(composerDraftRef.current || savedDraft);
      }
      if (changedThread || threadMessagesStateRef.current.conversationId !== nextActive) {
        setConversationMessagesAtomic(nextActive, []);
        const targetRoom = resolveThreadRoomKey(baseLocalChatRoomKeyRef.current, nextActive);
        if (targetRoom) {
          const epoch = conversationSwitchEpochRef.current;
          void getLocalChatDagEngine()
            .reconstructRoomMessages(targetRoom, { maxMessages: 2000 })
            .then((loaded) => {
              if (
                conversationSwitchEpochRef.current !== epoch ||
                activeConversationIdRef.current !== nextActive
              ) {
                return;
              }
              const sanitized = sanitizeHydratedMessages(loaded as ChatMessage[]);
              if (sanitized.length > 0) {
                setConversationMessagesAtomic(nextActive, sanitized);
              }
            })
            .catch(() => {});
        }
      }
    } else {
      const initialMain = createConversationMeta({
        id: MAIN_CONVERSATION_ID,
        title: DEFAULT_CONVERSATION_TITLE,
        titleSource: 'default',
      });
      const routed = resolveRouteConversation(
        { conversations: [initialMain], activeConversationId: MAIN_CONVERSATION_ID, deletedIds: [] },
        {
          routeConversationId: routeEntry.conversationId,
          startNewChat: entryStartsNewChat && !routeEntry.conversationId,
        }
      );
      applyRouteUrlFix(routed.redirectHome);
      setConversations(routed.conversations);
      setDeletedConversationIds([]);
      const nextActive = routed.activeConversationId;
      if (activeConversationIdRef.current !== nextActive) {
        conversationSwitchEpochRef.current += 1;
      }
      activeConversationIdRef.current = nextActive;
      setActiveConversationId(nextActive);
      if (threadMessagesStateRef.current.conversationId !== nextActive) {
        setConversationMessagesAtomic(nextActive, []);
      }
    }
    setRouteHydrated(true);
  }, [authChecked, authSession, workspaceUserKey, setConversationMessagesAtomic]);

  // A blank new chat lives at `/`; as soon as it has content it gets its own `/chat/<id>` link.
  useEffect(() => {
    if (typeof window === 'undefined' || !routeHydrated || !authSession) return;
    if (studioView === 'settings' || studioView === 'voice') return;
    if (isHydratingThread) return;
    if (
      threadMessagesState.conversationId !== activeConversationId ||
      threadMessagesState.messages.length === 0
    ) {
      return;
    }
    const path = window.location.pathname.replace(/\/+$/, '') || '/';
    if (path === '/' || path === '/chat') {
      writeStudioUrl(conversationPath(activeConversationId), 'replace');
    }
  }, [routeHydrated, authSession, studioView, isHydratingThread, threadMessagesState, activeConversationId]);

  // Persist conversation list per user in localStorage on every metadata update
  useEffect(() => {
    if (typeof window === 'undefined' || !workspaceUserKey) return;
    if (hydratedConversationsUserKeyRef.current !== workspaceUserKey) return;
    saveConversationState(workspaceUserKey, {
      conversations,
      activeConversationId,
      deletedIds: deletedConversationIds,
    });
  }, [workspaceUserKey, conversations, activeConversationId, deletedConversationIds]);

  // Keep active conversation metadata (title, preview, count, updatedAt) synchronized with messages
  // Works seamlessly for BOTH text chat and Gemini Live voice turns!
  useEffect(() => {
    const { conversationId: convId, messages: convMsgs } = threadMessagesState;
    if (convId !== activeConversationId) return;
    const cleanMsgs = convMsgs.filter(
      (m) => typeof m.text === 'string' && m.text.trim().length > 0
    );
    if (cleanMsgs.length === 0) return;

    const firstUser = cleanMsgs.find((m) => m.role === 'user');
    const firstAgent = cleanMsgs.find((m) => m.role === 'agent');
    const lastMsg = cleanMsgs[cleanMsgs.length - 1]!;
    const latestTs =
      typeof lastMsg.createdAtMs === 'number' && Number.isFinite(lastMsg.createdAtMs)
        ? lastMsg.createdAtMs
        : Date.now();
    const preview = buildMessagePreview(lastMsg.text);

    setConversations((prev) => {
      const existing = prev.find((c) => c.id === convId);
      const base =
        existing ||
        createConversationMeta({
          id: convId,
          title: DEFAULT_CONVERSATION_TITLE,
          titleSource: 'default',
          nowMs: latestTs,
        });

      let nextTitle = base.title;
      let nextSource = base.titleSource;
      if (base.titleSource === 'default' && firstUser?.text) {
        const derived = deriveInstantConversationTitle(firstUser.text);
        if (derived !== DEFAULT_CONVERSATION_TITLE) {
          nextTitle = derived;
          nextSource = 'heuristic';
        }
      } else if (base.titleSource === 'default' && cleanMsgs.length > 0 && convId === MAIN_CONVERSATION_ID) {
        nextTitle = 'General Conversation';
        nextSource = 'heuristic';
      }

      const nextUpdatedAt = Math.max(base.updatedAtMs, latestTs);
      if (
        existing &&
        existing.title === nextTitle &&
        existing.titleSource === nextSource &&
        existing.messageCount === cleanMsgs.length &&
        existing.lastMessagePreview === preview &&
        existing.updatedAtMs === nextUpdatedAt
      ) {
        return prev;
      }

      const updated: ChatConversationMeta = {
        ...base,
        title: nextTitle,
        titleSource: nextSource,
        messageCount: cleanMsgs.length,
        lastMessagePreview: preview,
        updatedAtMs: nextUpdatedAt,
      };
      if (!existing) return [updated, ...prev];
      return prev.map((c) => (c.id === convId ? updated : c));
    });

    // Background non-blocking AI title polish (fires once per new thread after first turn pair)
    const currentMeta = conversationsRef.current.find((c) => c.id === convId);
    const eligibleForAiTitle =
      Boolean(firstUser?.text) &&
      Boolean(firstAgent?.text) &&
      !aiTitledConvIdsRef.current.has(convId) &&
      (!currentMeta ||
        currentMeta.titleSource === 'default' ||
        currentMeta.titleSource === 'heuristic') &&
      !reauthRequired;

    if (eligibleForAiTitle && firstUser?.text) {
      aiTitledConvIdsRef.current.add(convId);
      const userSample = firstUser.text;
      const agentSample = firstAgent?.text || '';
      void requestAiConversationTitle(userSample, agentSample).then((aiTitle) => {
        if (!aiTitle) return;
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId && c.titleSource !== 'user'
              ? { ...c, title: aiTitle, titleSource: 'ai' }
              : c
          )
        );
      });
    }
  }, [threadMessagesState, activeConversationId, reauthRequired]);

  // Debounced cross-device sync of conversation titles/pins/tombstones into user_records.preferences_json
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!authChecked || !authSession || !userRecordsHydratedRef.current || reauthRequired) return;
    if (!effectiveUserAddress && !effectiveGmail) return;

    const persistableConvs = conversations
      .filter((c) => !isEmptyDraftConversation(c))
      .slice(0, 100);
    const compactPayload = JSON.stringify({
      chatConversations: persistableConvs,
      deletedConversationIds: deletedConversationIds.slice(-100),
    });
    if (compactPayload === lastSyncedConvMetaJsonRef.current) return;

    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      void backendFetch(`${getBackendBaseUrl()}/api/user-records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preferences: {
            chatConversations: persistableConvs,
            deletedConversationIds: deletedConversationIds.slice(-100),
          },
        }),
      })
        .then((res) => {
          if (!cancelled && res.ok) {
            lastSyncedConvMetaJsonRef.current = compactPayload;
          }
        })
        .catch(() => {
          // Silent background sync — retries on next update
        });
    }, 750);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    authChecked,
    authSession,
    reauthRequired,
    effectiveUserAddress,
    effectiveGmail,
    canonicalServerRoomKey,
    conversations,
    deletedConversationIds,
  ]);

  const syncFromLocalDeviceAndMemWalRef = useRef<((reason?: string) => Promise<void>) | null>(null);

  const switchToConversationThread = useCallback(
    async (
      targetId: string,
      opts?: { isBrandNew?: boolean; focusComposer?: boolean; urlMode?: StudioUrlMode }
    ) => {
      const prevConvId = activeConversationIdRef.current;
      const prevRoomKey = localChatRoomKeyRef.current;
      const prevState = threadMessagesStateRef.current;
      const prevMsgs = prevState.conversationId === prevConvId ? prevState.messages : [];
      const targetRoomKey = resolveThreadRoomKey(baseLocalChatRoomKey, targetId);

      // If abandoning an untouched empty "New Chat" draft to another conversation, let it vanish cleanly (Gemini style)
      const prevMeta = conversationsRef.current.find((c) => c.id === prevConvId);
      const abandoningEmptyDraft =
        prevConvId !== targetId &&
        prevMsgs.length === 0 &&
        isEmptyDraftConversation(prevMeta);

      if (abandoningEmptyDraft) {
        if (workspaceUserKey && prevConvId) {
          saveThreadComposerDraft(workspaceUserKey, prevConvId, '');
        }
        setConversations((prev) => pruneAbandonedEmptyDrafts(prev, targetId));
      } else {
        // Persist outgoing thread draft & flush outgoing messages before switching
        if (workspaceUserKey && prevConvId) {
          saveThreadComposerDraft(workspaceUserKey, prevConvId, composerDraftRef.current);
        }
        if (prevRoomKey && prevMsgs.length > 0 && prevConvId !== targetId) {
          const engine = getLocalChatDagEngine();
          void engine
            .ingestMessages({
              roomKey: prevRoomKey,
              userAddress: verifiedPasskeyOwner || effectiveUserAddress,
              userGmail: effectiveGmail,
              vaultId: effectiveUserAddress,
              sessionId: sessionStoreSessionId,
              source: 'live',
              messages: sanitizeHydratedMessages(prevMsgs),
            })
            .then(() => {
              void flushPendingChatSync([prevRoomKey]);
            })
            .catch(() => {});
        }
      }

      const epoch = ++conversationSwitchEpochRef.current;
      activeConversationIdRef.current = targetId;
      setActiveConversationId(targetId);
      setConversationMessagesAtomic(targetId, []);
      writeStudioUrl(opts?.isBrandNew ? '/' : conversationPath(targetId), opts?.urlMode ?? 'push');

      // Clear per-thread transient UI state
      setHeaderRenamingTitle(false);
      setPendingConfirmation(null);
      setPendingOwnerSend(null);
      setPendingTrustedRecipient(null);
      setPendingSolanaPtbPolicy(null);
      setHistoricalWindowMessages(null);
      setChatSearchOpen(false);
      setChatSearchQuery('');
      setChatSearchJumpTurnKey(null);
      setLiveTranscript('');
      setLiveOutputText('');
      setLiveProgressRun(null);
      setLatestReceipt(null);

      // Restore target thread's composer draft
      const nextDraft = workspaceUserKey ? loadThreadComposerDraft(workspaceUserKey, targetId) : '';
      composerDraftRef.current = nextDraft;
      setComposerDraft(nextDraft);

      // Mark Gemini Live idle context dirty so voice picks up the newly selected thread
      if (prevConvId !== targetId) {
        markConversationContextDirtyRef.current?.();
      }

      if (opts?.isBrandNew) {
        setIsHydratingThread(false);
        if (opts.focusComposer) {
          window.setTimeout(() => {
            document.querySelector<HTMLTextAreaElement>('[data-chat-composer-input="true"]')?.focus();
          }, 40);
        }
        return;
      }

      // Show calm skeleton shimmer while hydrating thread from local IndexedDB
      setIsHydratingThread(true);
      if (!targetRoomKey) {
        setIsHydratingThread(false);
        return;
      }
      try {
        const engine = getLocalChatDagEngine();
        if (targetId !== MAIN_CONVERSATION_ID && baseLocalChatRoomKey && targetRoomKey !== baseLocalChatRoomKey) {
          const targetMeta = conversationsRef.current.find((c) => c.id === targetId);
          if (targetMeta?.createdAtMs) {
            await engine
              .decontaminateThreadRoom({
                baseRoomKey: baseLocalChatRoomKey,
                threadRoomKey: targetRoomKey,
                threadCreatedAtMs: targetMeta.createdAtMs,
              })
              .catch(() => {});
          }
        }
        const loaded = await engine.reconstructRoomMessages(targetRoomKey, { maxMessages: 2000 });
        if (
          conversationSwitchEpochRef.current !== epoch ||
          activeConversationIdRef.current !== targetId
        ) {
          return;
        }
        const sanitized = sanitizeHydratedMessages(loaded as ChatMessage[]);
        setConversationMessagesAtomic(targetId, sanitized);
      } catch {
        if (
          conversationSwitchEpochRef.current === epoch &&
          activeConversationIdRef.current === targetId
        ) {
          setConversationMessagesAtomic(targetId, []);
        }
      } finally {
        if (conversationSwitchEpochRef.current === epoch) {
          setIsHydratingThread(false);
        }
      }
      // Always pull remote cross-device updates when opening any thread (fast cursor check)
      void syncFromLocalDeviceAndMemWalRef.current?.('thread-switch');
      if (opts?.focusComposer) {
        window.setTimeout(() => {
          document.querySelector<HTMLTextAreaElement>('[data-chat-composer-input="true"]')?.focus();
        }, 40);
      }
    },
    [
      baseLocalChatRoomKey,
      workspaceUserKey,
      verifiedPasskeyOwner,
      effectiveUserAddress,
      effectiveGmail,
      sessionStoreSessionId,
      flushPendingChatSync,
      setConversationMessagesAtomic,
    ]
  );

  const handleSelectConversation = useCallback(
    (conversationId: string) => {
      if (conversationId === activeConversationIdRef.current) {
        if (isSettingsView) navigateView('chat');
        return;
      }
      // The thread switch below pushes the new `/chat/<id>` URL itself.
      if (isSettingsView) setStudioView('chat');
      void switchToConversationThread(conversationId);
    },
    [isSettingsView, switchToConversationThread]
  );

  const startNewChat = useCallback(
    (opts?: { urlMode?: StudioUrlMode; focusComposer?: boolean }) => {
      const urlMode = opts?.urlMode ?? 'push';
      // If already sitting on an unused blank "New Chat", reuse it cleanly instead of spawning duplicates
      const current = conversationsRef.current.find((c) => c.id === activeConversationIdRef.current);
      if (
        current &&
        current.titleSource === 'default' &&
        current.messageCount === 0 &&
        messagesRef.current.length === 0
      ) {
        writeStudioUrl('/', urlMode);
        if (opts?.focusComposer !== false) {
          window.setTimeout(() => {
            document.querySelector<HTMLTextAreaElement>('[data-chat-composer-input="true"]')?.focus();
          }, 40);
        }
        return;
      }

      const fresh = createConversationMeta({
        title: DEFAULT_CONVERSATION_TITLE,
        titleSource: 'default',
        nowMs: Date.now(),
      });
      setConversations((prev) => [fresh, ...pruneAbandonedEmptyDrafts(prev)]);
      void switchToConversationThread(fresh.id, {
        isBrandNew: true,
        focusComposer: opts?.focusComposer !== false,
        urlMode,
      });
    },
    [switchToConversationThread]
  );

  const handleCreateNewConversation = useCallback(() => {
    if (isSettingsView) setStudioView('chat');
    startNewChat();
  }, [isSettingsView, startNewChat]);

  const openConversationFromRoute = useCallback(
    (rawId: string) => {
      const id = sanitizeConversationId(rawId);
      if (id === activeConversationIdRef.current) return;
      if (
        !conversationsRef.current.some((c) => c.id === id) &&
        !deletedConversationIdsRef.current.includes(id)
      ) {
        setConversations((prev) =>
          prev.some((c) => c.id === id) ? prev : [createConversationMeta({ id }), ...prev]
        );
      }
      void switchToConversationThread(id, { urlMode: 'none' });
    },
    [switchToConversationThread]
  );

  useEffect(() => {
    routeNavRef.current = {
      openConversation: openConversationFromRoute,
      openNewChat: () => startNewChat({ urlMode: 'none', focusComposer: false }),
    };
  }, [openConversationFromRoute, startNewChat]);

  const handleRenameConversation = useCallback((conversationId: string, nextTitle: string) => {
    const clean = sanitizeConversationTitle(nextTitle);
    setConversations((prev) =>
      prev.map((c) =>
        c.id === conversationId
          ? { ...c, title: clean, titleSource: 'user', updatedAtMs: Math.max(c.updatedAtMs, Date.now()) }
          : c
      )
    );
  }, []);

  const handleTogglePinConversation = useCallback((conversationId: string) => {
    setConversations((prev) =>
      prev.map((c) =>
        c.id === conversationId
          ? { ...c, pinned: !c.pinned, updatedAtMs: Math.max(c.updatedAtMs, Date.now()) }
          : c
      )
    );
  }, []);

  const handleDeleteConversation = useCallback(
    (conversationId: string) => {
      const roomToDelete = resolveThreadRoomKey(baseLocalChatRoomKey, conversationId);
      if (roomToDelete) {
        void getLocalChatDagEngine().deleteRoom(roomToDelete).catch(() => {});
        void deleteChatDagFromLocalMachineDaemon(roomToDelete).catch(() => {});
      }
      if (workspaceUserKey) {
        saveThreadComposerDraft(workspaceUserKey, conversationId, '');
      }
      if (conversationId !== MAIN_CONVERSATION_ID) {
        setDeletedConversationIds((prev) =>
          prev.includes(conversationId) ? prev : [...prev, conversationId].slice(-120)
        );
      }

      const remaining = conversationsRef.current.filter((c) => c.id !== conversationId);
      if (remaining.length === 0) {
        const replacement = createConversationMeta({
          title: DEFAULT_CONVERSATION_TITLE,
          titleSource: 'default',
          nowMs: Date.now(),
        });
        setConversations([replacement]);
        void switchToConversationThread(replacement.id, {
          isBrandNew: true,
          focusComposer: true,
          urlMode: 'replace',
        });
        return;
      }

      setConversations(remaining);
      if (activeConversationIdRef.current === conversationId) {
        void switchToConversationThread(remaining[0]!.id, { urlMode: 'replace' });
      }
    },
    [baseLocalChatRoomKey, workspaceUserKey, switchToConversationThread]
  );

  // Global keyboard shortcuts matching Gemini / Claude / ChatGPT:
  // Cmd/Ctrl+B toggles conversations sidebar; Cmd/Ctrl+Shift+O starts a New Chat
  useEffect(() => {
    if (typeof window === 'undefined' || !authSession || isSettingsView) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === 'b' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (key === 'o' && e.shiftKey && !e.altKey) {
        e.preventDefault();
        handleCreateNewConversation();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authSession, isSettingsView, handleCreateNewConversation]);

  const buildSerializedUserRecord = useCallback(
    (
      _msgs?: ChatMessage[],
      override?: { callName?: string; pron?: string; policyId?: string }
    ): string => {
      const st = latestRecordStateRef.current;
      // Chat messages live locally in IndexedDB + ~/.iwallet/chat-dag + MemWal (zero per-turn Supabase Disk IO).
      return JSON.stringify({
        userAddress: st.verifiedPasskeyOwner || st.effectiveUserAddress || '',
        gmail: st.effectiveGmail || '',
        authMode: st.hasVerifiedPasskey ? 'google-passkey' : '',
        iwalletAgentName: st.iwalletAgentName || '',
        iwalletIdentityId: st.effectiveUserAddress || '',
        iwalletSuinsName: st.iwalletSuinsName || '',
        agentCallName: override?.callName ?? st.agentCallName ?? '',
        agentPronunciation: override?.pron ?? st.agentPronunciation ?? '',
        activePolicyId: override?.policyId ?? st.syncedPolicyId ?? '',
        maxBudgetSui: st.maxBudgetSui || '0.5',
        gasStationTxDigest: st.gasStationTxDigest || '',
        latestReceipt: null,
      });
    },
    []
  );

  const promptGoogleReauth = useCallback((reason?: string, pendingPrompt?: string) => {
    if (typeof window !== 'undefined' && pendingPrompt && pendingPrompt.trim()) {
      try {
        window.sessionStorage.setItem('iwallet_pending_prompt', pendingPrompt.trim());
      } catch {
        // ignore storage quota errors
      }
    }
    clearBackendSession();
    setReauthRequired(true);
    setReauthReason(
      reason ||
        'Your sign-in session expired on this device. Tap Continue with Google to reconnect and pick up right where you left off.'
    );
  }, []);

  const syncFromLocalDeviceAndMemWal = useCallback(
    async (reason?: string) => {
      if (typeof window === 'undefined' || !localChatRoomKey) return;
      const reqEpoch = conversationSwitchEpochRef.current;
      const reqConvId = activeConversationIdRef.current;
      const reqBaseRoom = (baseLocalChatRoomKeyRef.current || baseLocalChatRoomKey || '').trim().toLowerCase();
      const reqRoomKey = resolveThreadRoomKey(reqBaseRoom, reqConvId) || localChatRoomKey;
      const engine = getLocalChatDagEngine();

      // 1. Hydrate immediately from local device IndexedDB (`chat_dag_nodes`)
      try {
        if (reqConvId !== MAIN_CONVERSATION_ID && reqBaseRoom && reqRoomKey !== reqBaseRoom) {
          const activeMeta = conversationsRef.current.find((c) => c.id === reqConvId);
          if (activeMeta?.createdAtMs) {
            const preCleaned = await engine
              .decontaminateThreadRoom({
                baseRoomKey: reqBaseRoom,
                threadRoomKey: reqRoomKey,
                threadCreatedAtMs: activeMeta.createdAtMs,
              })
              .catch(() => ({ removedNodes: 0, remainingNodes: 0 }));
            if (preCleaned.removedNodes > 0) {
              const cleanSnap = await engine.exportRoomSnapshot(reqRoomKey);
              void mirrorChatDagToLocalMachineDaemon({
                roomKey: cleanSnap.roomKey,
                nodes: cleanSnap.nodes,
                edges: cleanSnap.edges,
                searchDocs: cleanSnap.searchDocs,
                syncMeta: cleanSnap.syncMeta,
                replace: true,
              });
            }
          }
        }
        const localMsgs = await engine.reconstructRoomMessages(reqRoomKey, {
          maxMessages: 2000,
        });
        if (
          conversationSwitchEpochRef.current !== reqEpoch ||
          activeConversationIdRef.current !== reqConvId
        ) {
          return;
        }
        if (localMsgs.length > 0) {
          const sanitizedLocal = sanitizeHydratedMessages(localMsgs as ChatMessage[]);
          updateMessagesForConversation(reqConvId, (prev) =>
            mergeClientAndServerMessages(sanitizedLocal, prev).merged
          );
        }
      } catch {
        // Non-fatal
      }

      // 2. On initial mount, also hydrate from `~/.iwallet/chat-dag/` if local machine daemon (:4789) is running
      if (reason === 'mount') {
        try {
          const daemonSnap = await loadChatDagFromLocalMachineDaemon(reqRoomKey);
          if (
            conversationSwitchEpochRef.current !== reqEpoch ||
            activeConversationIdRef.current !== reqConvId
          ) {
            return;
          }
          if (daemonSnap && Array.isArray(daemonSnap.chat_dag_nodes) && daemonSnap.chat_dag_nodes.length > 0) {
            const imported = await engine.ingestPortableSegments({
              roomKey: reqRoomKey,
              source: 'daemon_mirror',
              segments: [
                {
                  segmentId: 'daemon_local_snapshot',
                  roomKey: reqRoomKey,
                  minClock: 0,
                  maxClock: Number(daemonSnap.syncMeta?.maxLamportClock || 0),
                  createdAtMs: Date.now(),
                  nodes: daemonSnap.chat_dag_nodes as any,
                  edges: (daemonSnap.chat_dag_edges || []) as any,
                },
              ],
            });
            if (
              conversationSwitchEpochRef.current !== reqEpoch ||
              activeConversationIdRef.current !== reqConvId
            ) {
              return;
            }
            if (imported.insertedNodes > 0) {
              const hydratedFromDaemon = await engine.reconstructRoomMessages(reqRoomKey, {
                maxMessages: 2000,
              });
              if (
                conversationSwitchEpochRef.current !== reqEpoch ||
                activeConversationIdRef.current !== reqConvId
              ) {
                return;
              }
              const sanitizedDaemon = sanitizeHydratedMessages(hydratedFromDaemon as ChatMessage[]);
              updateMessagesForConversation(reqConvId, (prev) =>
                mergeClientAndServerMessages(sanitizedDaemon, prev).merged
              );
            }
          }
        } catch {
          // Silently ignore if local daemon is not running
        }
      }

      // 3. Silently pull cross-device DAG checkpoints + conversation directory across ALL threads
      if (reauthRequired) return;
      if (memWalPullInFlightRef.current) {
        memWalPullQueuedAgainRef.current = true;
        return;
      }

      memWalPullInFlightRef.current = true;
      try {
        let loopCount = 0;
        do {
          memWalPullQueuedAgainRef.current = false;
          loopCount += 1;

          const currentBase = (baseLocalChatRoomKeyRef.current || reqBaseRoom).trim().toLowerCase();
          if (!currentBase) break;
          const baseMeta = await engine.getSyncMeta(currentBase);
          const needsReconcile = durableReconciledForRoomRef.current !== currentBase;
          const needsUpgradeFullPull =
            (baseMeta.durableReconcileVersion ?? 0) < DURABLE_RECONCILE_VERSION;

          // If this device is upgrading from an older sync schema (< v4) or has no forward `db:` cursor,
          // start a newest-first full reconciliation pass (`cursor = null`) so any previously missed
          // segments or stale cursors self-heal immediately (Page 0 renders latest turns in ~250ms).
          const storedCursor =
            baseMeta.lastMemWalCursor && baseMeta.lastMemWalCursor.startsWith('db:')
              ? baseMeta.lastMemWalCursor
              : null;
          let pageCursor: string | null = needsUpgradeFullPull ? null : storedCursor;
          const startedIncremental = Boolean(pageCursor);
          let knownSegIds = needsUpgradeFullPull ? [] : [...baseMeta.syncedSegmentIds];
          const serverDurableIds = new Set<string>();
          const confirmedRemoteNodeIds = new Set<string>();
          let sawDurableInventory = false;
          let resolvedBaseRoom = currentBase;
          let activeRoomUpdatedEver = false;
          let activeTargetConvId = activeConversationIdRef.current;
          let activeTargetRoom = resolveThreadRoomKey(resolvedBaseRoom, activeTargetConvId);
          const touchedThreadRooms = new Map<string, string>(); // convId -> targetRoomKey
          let mergedDeletedSet = new Set<string>(deletedConversationIdsRef.current);
          let highWaterCursor: string | null = storedCursor;
          let didCatchUpReset = false;
          let backfillIncomplete = false;

          const refreshActiveStageFromLocalDag = async (targetConvId: string, targetRoom: string) => {
            if (activeConversationIdRef.current !== targetConvId) return;
            const refreshed = await engine.reconstructRoomMessages(targetRoom, {
              maxMessages: 2000,
            });
            if (activeConversationIdRef.current !== targetConvId) return;
            const sanitizedRefreshed = sanitizeHydratedMessages(refreshed as ChatMessage[]);
            updateMessagesForConversation(targetConvId, (prev) =>
              mergeClientAndServerMessages(sanitizedRefreshed, prev).merged
            );
          };

          for (let page = 0; page < 30; page += 1) {
            const prevPageCursor = pageCursor;
            const pulled = await pullChatDagSegmentsFromMemWal({
              cursor: pageCursor,
              knownSegmentIds: knownSegIds,
              includeInventory: page === 0 && (needsReconcile || !pageCursor),
            });
            if (!pulled?.ok) {
              if (!startedIncremental || didCatchUpReset) backfillIncomplete = true;
              break;
            }

            if (pulled.canonicalRoomKey) {
              const canon = pulled.canonicalRoomKey.trim().toLowerCase();
              if (canon) {
                resolvedBaseRoom = canon;
                if (canon !== baseLocalChatRoomKeyRef.current) {
                  setCanonicalServerRoomKey(canon);
                }
              }
            }

            if (pulled.highWaterCursor && pulled.highWaterCursor.startsWith('db:')) {
              highWaterCursor = pulled.highWaterCursor;
            } else if (
              pulled.nextCursor &&
              pulled.nextCursor.startsWith('db:') &&
              (!highWaterCursor || prevPageCursor === null || prevPageCursor.startsWith('db:'))
            ) {
              highWaterCursor = pulled.nextCursor;
            }

            // Merge cross-device conversation titles, pins, and deletion tombstones on every pull
            if (
              (Array.isArray(pulled.chatConversations) && pulled.chatConversations.length > 0) ||
              (Array.isArray(pulled.deletedConversationIds) && pulled.deletedConversationIds.length > 0)
            ) {
              const mergedConvs = mergeConversationStates(
                {
                  conversations: conversationsRef.current,
                  activeConversationId: activeConversationIdRef.current,
                  deletedIds: deletedConversationIdsRef.current,
                },
                {
                  conversations: pulled.chatConversations,
                  deletedIds: pulled.deletedConversationIds,
                }
              );
              mergedDeletedSet = new Set(mergedConvs.deletedIds);
              for (const delId of mergedConvs.deletedIds) {
                const delRoom = resolveThreadRoomKey(resolvedBaseRoom, delId);
                if (delRoom) {
                  void engine.deleteRoom(delRoom).catch(() => {});
                  void deleteChatDagFromLocalMachineDaemon(delRoom).catch(() => {});
                }
              }
              if (mergedConvs.conversations.length > 0) {
                lastSyncedConvMetaJsonRef.current = JSON.stringify({
                  chatConversations: mergedConvs.conversations.slice(0, 100),
                  deletedConversationIds: mergedConvs.deletedIds.slice(-100),
                });
                setConversations(mergedConvs.conversations);
                setDeletedConversationIds(mergedConvs.deletedIds);
                if (
                  mergedDeletedSet.has(activeConversationIdRef.current) &&
                  mergedConvs.activeConversationId !== activeConversationIdRef.current
                ) {
                  void switchToConversationThread(mergedConvs.activeConversationId, {
                    urlMode: 'replace',
                  });
                }
              }
            }

            if (Array.isArray(pulled.durableSegmentIds)) {
              if (page === 0 && (needsReconcile || !prevPageCursor)) {
                sawDurableInventory = true;
              }
              for (const sid of pulled.durableSegmentIds) {
                if (sid) serverDurableIds.add(sid);
              }
            }

            const pulledSegments = Array.isArray(pulled.segments) ? pulled.segments : [];
            const scannedIds = Array.isArray(pulled.scannedSegmentIds)
              ? pulled.scannedSegmentIds.filter(Boolean)
              : [];
            activeTargetConvId = activeConversationIdRef.current;
            activeTargetRoom = resolveThreadRoomKey(resolvedBaseRoom, activeTargetConvId);
            let pageActiveUpdated = page === 0 && resolvedBaseRoom !== currentBase;

            if (pulledSegments.length > 0 || scannedIds.length > 0) {
              // Group segments by canonical local roomKey (extracting `::thread::<convId>` safely)
              const segsByRoom = new Map<string, typeof pulledSegments>();
              const newlySeenSegIds: string[] = [...scannedIds];
              for (const seg of pulledSegments) {
                if (seg.segmentId) newlySeenSegIds.push(seg.segmentId);
                for (const rawNode of seg.nodes || []) {
                  if (typeof rawNode?.nodeId === 'string' && rawNode.nodeId) {
                    confirmedRemoteNodeIds.add(rawNode.nodeId);
                  }
                }
                const rawSegRoom = String(seg.roomKey || '').trim().toLowerCase();
                const threadMarkerIdx = rawSegRoom.lastIndexOf('::thread::');
                const convId =
                  threadMarkerIdx >= 0
                    ? rawSegRoom.slice(threadMarkerIdx + '::thread::'.length).trim()
                    : MAIN_CONVERSATION_ID;
                if (convId !== MAIN_CONVERSATION_ID && mergedDeletedSet.has(convId)) {
                  continue;
                }
                const targetRoom = resolveThreadRoomKey(resolvedBaseRoom, convId);
                const bucket = segsByRoom.get(targetRoom) || [];
                bucket.push({ ...seg, roomKey: targetRoom });
                segsByRoom.set(targetRoom, bucket);
                touchedThreadRooms.set(convId, targetRoom);
              }

              for (const [segRoom, roomSegs] of segsByRoom.entries()) {
                const ingested = await engine.ingestPortableSegments({
                  roomKey: segRoom,
                  segments: roomSegs,
                  source: 'memwal_restore',
                });
                const currentActiveRoom = resolveThreadRoomKey(
                  resolvedBaseRoom,
                  activeConversationIdRef.current
                );
                if (
                  (ingested.insertedNodes > 0 || ingested.updatedNodes > 0) &&
                  segRoom === currentActiveRoom
                ) {
                  activeTargetConvId = activeConversationIdRef.current;
                  activeTargetRoom = currentActiveRoom;
                  pageActiveUpdated = true;
                  activeRoomUpdatedEver = true;
                }
              }

              if (newlySeenSegIds.length > 0) {
                knownSegIds = Array.from(new Set([...knownSegIds, ...newlySeenSegIds])).slice(-4000);
              }
            }

            // Progressive rendering: paint Page 0 (latest turns!) and each subsequent page immediately
            // instead of blocking the user until all historical pages finish downloading.
            if (pageActiveUpdated) {
              activeRoomUpdatedEver = true;
              await refreshActiveStageFromLocalDag(activeTargetConvId, activeTargetRoom);
            }

            // Advance pagination cursor cleanly — NEVER break just because pulledSegments.length === 0
            // when the server reports hasMore === true (all rows on this page may already be in knownSegIds).
            const nextPageCursor =
              pulled.olderCursor && pulled.olderCursor.startsWith('db_before:')
                ? pulled.olderCursor
                : pulled.nextCursor;

            if (pulled.hasMore && nextPageCursor && nextPageCursor !== prevPageCursor) {
              pageCursor = nextPageCursor;
              continue;
            }

            // Self-healing catch-up: if an incremental `db:` poll revealed that the server's durable
            // inventory contains segment IDs missing from this device's knownSegIds, immediately run
            // a newest-first catch-up pass (`cursor = null`) to fetch ONLY those missing segments.
            if (startedIncremental && !didCatchUpReset && sawDurableInventory && serverDurableIds.size > 0) {
              const knownSet = new Set(knownSegIds);
              let hasMissingFromServer = false;
              for (const sid of serverDurableIds) {
                if (!knownSet.has(sid)) {
                  hasMissingFromServer = true;
                  break;
                }
              }
              if (hasMissingFromServer) {
                didCatchUpReset = true;
                pageCursor = null;
                continue;
              }
            }

            break;
          }

          // Persist updated knownSegmentIds & forward high-water cursor once pagination finishes cleanly
          await engine.updateSyncMeta(resolvedBaseRoom, {
            syncedSegmentIds: knownSegIds.slice(-4000),
            ...(!backfillIncomplete && highWaterCursor && highWaterCursor.startsWith('db:')
              ? { lastMemWalCursor: highWaterCursor }
              : {}),
            lastMemWalPullAtMs: Date.now(),
          });

          // Synthesize or refresh sidebar conversation metadata for every thread that received remote segments
          if (touchedThreadRooms.size > 0) {
            const threadPatches: Array<{
              convId: string;
              title: string;
              preview: string;
              count: number;
              latestTs: number;
              createdAtMs: number;
            }> = [];
            for (const [convId, tRoom] of touchedThreadRooms.entries()) {
              if (convId !== MAIN_CONVERSATION_ID && mergedDeletedSet.has(convId)) continue;
              const threadMsgs = sanitizeHydratedMessages(
                (await engine.reconstructRoomMessages(tRoom, { maxMessages: 2000 })) as ChatMessage[]
              );
              const cleanMsgs = threadMsgs.filter(
                (m) => typeof m.text === 'string' && m.text.trim().length > 0
              );
              if (cleanMsgs.length === 0) continue;
              const firstUser = cleanMsgs.find((m) => m.role === 'user');
              const firstMsg = cleanMsgs[0]!;
              const lastMsg = cleanMsgs[cleanMsgs.length - 1]!;
              const createdAtMs =
                typeof firstMsg.createdAtMs === 'number' && Number.isFinite(firstMsg.createdAtMs)
                  ? firstMsg.createdAtMs
                  : Date.now();
              const latestTs =
                typeof lastMsg.createdAtMs === 'number' && Number.isFinite(lastMsg.createdAtMs)
                  ? lastMsg.createdAtMs
                  : Date.now();
              const derivedTitle = firstUser?.text
                ? deriveInstantConversationTitle(firstUser.text)
                : convId === MAIN_CONVERSATION_ID
                  ? 'General Conversation'
                  : DEFAULT_CONVERSATION_TITLE;
              threadPatches.push({
                convId,
                title: derivedTitle,
                preview: buildMessagePreview(lastMsg.text),
                count: cleanMsgs.length,
                latestTs,
                createdAtMs,
              });
            }
            if (threadPatches.length > 0) {
              setConversations((prev) => {
                const byId = new Map(prev.map((c) => [c.id, c]));
                let changed = false;
                for (const p of threadPatches) {
                  const existing = byId.get(p.convId);
                  if (!existing) {
                    changed = true;
                    byId.set(
                      p.convId,
                      createConversationMeta({
                        id: p.convId,
                        title: p.title,
                        titleSource: p.title === DEFAULT_CONVERSATION_TITLE ? 'default' : 'heuristic',
                        nowMs: p.createdAtMs,
                        lastMessagePreview: p.preview,
                        messageCount: p.count,
                      })
                    );
                    const created = byId.get(p.convId)!;
                    created.updatedAtMs = Math.max(created.updatedAtMs, p.latestTs);
                  } else {
                    const nextCount = Math.max(existing.messageCount, p.count);
                    const nextUpdated = Math.max(existing.updatedAtMs, p.latestTs);
                    const nextPreview =
                      p.latestTs >= existing.updatedAtMs || !existing.lastMessagePreview
                        ? p.preview
                        : existing.lastMessagePreview;
                    const upgradeTitle =
                      existing.titleSource === 'default' && p.title !== DEFAULT_CONVERSATION_TITLE;
                    if (
                      nextCount !== existing.messageCount ||
                      nextUpdated !== existing.updatedAtMs ||
                      nextPreview !== existing.lastMessagePreview ||
                      upgradeTitle
                    ) {
                      changed = true;
                      byId.set(p.convId, {
                        ...existing,
                        ...(upgradeTitle ? { title: p.title, titleSource: 'heuristic' as const } : {}),
                        messageCount: nextCount,
                        updatedAtMs: nextUpdated,
                        lastMessagePreview: nextPreview,
                      });
                    }
                  }
                }
                if (!changed) return prev;
                return Array.from(byId.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
              });
            }
          }

          // Self-healing decontamination: scrub any pre-creation `main` duplicates from non-main
          // local IndexedDB thread rooms once per session/account so previously squished threads
          // immediately separate cleanly without losing a single genuine message.
          if (
            resolvedBaseRoom &&
            !backfillIncomplete &&
            decontaminatedForRoomRef.current !== resolvedBaseRoom
          ) {
            decontaminatedForRoomRef.current = resolvedBaseRoom;
            for (const conv of conversationsRef.current) {
              if (!conv?.id || conv.id === MAIN_CONVERSATION_ID || mergedDeletedSet.has(conv.id)) {
                continue;
              }
              const tRoom = resolveThreadRoomKey(resolvedBaseRoom, conv.id);
              if (!tRoom || tRoom === resolvedBaseRoom) continue;
              const cleaned = await engine
                .decontaminateThreadRoom({
                  baseRoomKey: resolvedBaseRoom,
                  threadRoomKey: tRoom,
                  threadCreatedAtMs: conv.createdAtMs,
                })
                .catch(() => ({ removedNodes: 0, remainingNodes: 0 }));
              if (cleaned.removedNodes > 0) {
                const cleanSnap = await engine.exportRoomSnapshot(tRoom);
                void mirrorChatDagToLocalMachineDaemon({
                  roomKey: cleanSnap.roomKey,
                  nodes: cleanSnap.nodes,
                  edges: cleanSnap.edges,
                  searchDocs: cleanSnap.searchDocs,
                  syncMeta: cleanSnap.syncMeta,
                  replace: true,
                });
                const cleanThreadMsgs = sanitizeHydratedMessages(
                  (await engine.reconstructRoomMessages(tRoom, { maxMessages: 2000 })) as ChatMessage[]
                );
                const cleanNonEmpty = cleanThreadMsgs.filter(
                  (m) => typeof m.text === 'string' && m.text.trim().length > 0
                );
                const lastClean = cleanNonEmpty[cleanNonEmpty.length - 1];
                setConversations((prev) =>
                  prev.map((c) =>
                    c.id === conv.id
                      ? {
                          ...c,
                          messageCount: cleanNonEmpty.length,
                          ...(lastClean ? { lastMessagePreview: buildMessagePreview(lastClean.text) } : {}),
                        }
                      : c
                  )
                );
                if (activeConversationIdRef.current === conv.id) {
                  setConversationMessagesAtomic(conv.id, cleanThreadMsgs);
                }
              }
            }
          }

          // Mirror active thread snapshot to local machine daemon (`:4789`) if updated
          if (activeRoomUpdatedEver && activeConversationIdRef.current === activeTargetConvId) {
            const snap = await engine.exportRoomSnapshot(activeTargetRoom);
            void mirrorChatDagToLocalMachineDaemon({
              roomKey: snap.roomKey,
              nodes: snap.nodes,
              edges: snap.edges,
              searchDocs: snap.searchDocs,
              syncMeta: snap.syncMeta,
            });
          }

          // 4. Self-heal any stranded local messages (e.g. from offline phone/laptop sessions or earlier
          //    degraded MemWal windows) by comparing ALL local rooms of this user against the server's
          //    complete durable inventory + confirmed remote nodeIds (never re-uploading synced nodes).
          if (needsReconcile && sawDurableInventory && !backfillIncomplete && resolvedBaseRoom) {
            durableReconciledForRoomRef.current = resolvedBaseRoom;
            const allLocalRooms = await engine.listAllRoomKeys().catch(() => [] as string[]);
            const threadPrefix = `${resolvedBaseRoom}::thread::`;
            const candidateRooms = new Set<string>([resolvedBaseRoom]);
            for (const c of conversationsRef.current) {
              if (c.id !== MAIN_CONVERSATION_ID && mergedDeletedSet.has(c.id)) continue;
              const rk = resolveThreadRoomKey(resolvedBaseRoom, c.id);
              if (rk) candidateRooms.add(rk);
            }
            for (const r of allLocalRooms) {
              const clean = r.trim().toLowerCase();
              if (clean === resolvedBaseRoom) {
                candidateRooms.add(clean);
              } else if (clean.startsWith(threadPrefix)) {
                const cid = clean.slice(threadPrefix.length);
                if (!mergedDeletedSet.has(cid)) candidateRooms.add(clean);
              }
            }

            const roomsNeedingPush: string[] = [];
            for (const rk of candidateRooms) {
              const requeued = await engine
                .requeueNodesMissingFromServer(
                  rk,
                  serverDurableIds,
                  DURABLE_RECONCILE_VERSION,
                  confirmedRemoteNodeIds
                )
                .catch(() => 0);
              if (requeued > 0) {
                roomsNeedingPush.push(rk);
              } else {
                const pendingExisting = await engine.buildPendingMemWalSegments(rk).catch(() => []);
                if (pendingExisting.length > 0) {
                  roomsNeedingPush.push(rk);
                } else {
                  await engine.markDurableReconciled(rk, DURABLE_RECONCILE_VERSION).catch(() => {});
                }
              }
            }
            if (roomsNeedingPush.length > 0) {
              void flushPendingChatSync(roomsNeedingPush);
            }
          }
        } while (memWalPullQueuedAgainRef.current && loopCount < 3);
      } catch {
        // Silent background sync — never interrupt user
      } finally {
        memWalPullInFlightRef.current = false;
      }
    },
    [
      localChatRoomKey,
      baseLocalChatRoomKey,
      reauthRequired,
      flushPendingChatSync,
      switchToConversationThread,
      setConversationMessagesAtomic,
      updateMessagesForConversation,
    ]
  );
  syncFromLocalDeviceAndMemWalRef.current = syncFromLocalDeviceAndMemWal;

  const syncChatFromUserRecords = useCallback(
    async (reason?: string) => {
      if (typeof window === 'undefined') return;
      if (!effectiveUserAddress && !effectiveGmail) return;

      // Always sync local IndexedDB + ~/.iwallet/chat-dag + MemWal cross-device checkpoints
      void syncFromLocalDeviceAndMemWal(reason);

      // Avoid hitting Supabase `/api/user-records` on tab focus/online/memwal_sync once profile hydrated
      if (
        userRecordsHydratedRef.current &&
        (reason === 'focus' || reason === 'online' || reason === 'memwal-updated')
      ) {
        return;
      }

      if (syncingUserRecordsRef.current) {
        syncUserRecordsQueuedRef.current = true;
        return;
      }

      syncingUserRecordsRef.current = true;
      try {
        const qs = new URLSearchParams();
        if (effectiveUserAddress) qs.set('address', effectiveUserAddress);
        if (effectiveGmail) qs.set('gmail', effectiveGmail);

        const res = await backendFetch(`${getBackendBaseUrl()}/api/user-records?${qs.toString()}`, {
          cache: 'no-store',
        });
        if (res.status === 401) {
          promptGoogleReauth(
            'Your sign-in session expired on this device. Tap Continue with Google to sync your messages.'
          );
          return;
        }
        if (!res.ok) return;
        const data = await res.json();
        if (!data || !data.ok) return;

        const serverCanonRoom =
          typeof data.canonicalRoomKey === 'string' && data.canonicalRoomKey.trim()
            ? data.canonicalRoomKey.trim().toLowerCase()
            : '';
        if (serverCanonRoom && serverCanonRoom !== baseLocalChatRoomKeyRef.current) {
          setCanonicalServerRoomKey(serverCanonRoom);
        }

        const curPolicy = latestRecordStateRef.current.syncedPolicyId;
        const nextPolicy =
          data.latestPolicyId && !curPolicy ? String(data.latestPolicyId) : curPolicy;
        if (data.latestPolicyId && !curPolicy) {
          setSyncedPolicyId(nextPolicy);
        }

        let nextCallName = latestRecordStateRef.current.agentCallName || '';
        let nextPron = latestRecordStateRef.current.agentPronunciation || '';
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

        const { merged } = mergeClientAndServerMessages(
          data.messages,
          messagesRef.current
        );

        if (
          (effectiveUserAddress && effectiveUserAddress.startsWith('0x')) ||
          effectiveGmail
        ) {
          lastSyncedUserRecordRef.current = buildSerializedUserRecord(merged, {
            callName: nextCallName,
            pron: nextPron,
            policyId: nextPolicy,
          });
        }

        // Reconcile Voice & Style + Chain Networks directly from Supabase `user_records.preferences_json`
        const dbPersona = data.voicePersona || data.preferences?.voicePersona;
        if (dbPersona && typeof dbPersona === 'object' && dbPersona.voiceName) {
          voiceDbHydratedRef.current = true;
          setVoicePersona({
            gender: dbPersona.gender === 'masculine' ? 'masculine' : 'feminine',
            voiceName: dbPersona.voiceName as UserVoicePersonaClient['voiceName'],
            diction: (dbPersona.dictionStyle || dbPersona.diction || 'conversational') as DictionStyleChoice,
            accentLocale: (dbPersona.accentLocale || 'en-US') as AccentLocaleChoice,
            customPersona: String(dbPersona.customPersona || ''),
          });
        }
        const dbVoiceSettings = data.voiceSettings || data.preferences?.voiceSettings;
        if (dbVoiceSettings && typeof dbVoiceSettings === 'object') {
          voiceDbHydratedRef.current = true;
          if (typeof dbVoiceSettings.echoProtectionEnabled === 'boolean') {
            setEchoProtectionEnabled(dbVoiceSettings.echoProtectionEnabled);
          }
          if (typeof dbVoiceSettings.bargeInEnabled === 'boolean') {
            setBargeInEnabled(dbVoiceSettings.bargeInEnabled);
          }
          if (typeof dbVoiceSettings.keepScreenAwake === 'boolean') {
            setKeepScreenAwake(dbVoiceSettings.keepScreenAwake);
          }
        }
        const dbChainNetworks = data.chainNetworks || data.preferences?.chainNetworks;
        if (dbChainNetworks && typeof dbChainNetworks === 'object') {
          chainNetworksDbHydratedRef.current = true;
          setChainNetworks({
            sui:
              dbChainNetworks.sui === 'mainnet' || dbChainNetworks.sui === 'devnet'
                ? dbChainNetworks.sui
                : 'testnet',
            solana:
              dbChainNetworks.solana === 'mainnet-beta' || dbChainNetworks.solana === 'testnet'
                ? dbChainNetworks.solana
                : 'devnet',
            stellar: dbChainNetworks.stellar === 'mainnet' ? 'mainnet' : 'testnet',
          });
        }
        if (data.preferences && typeof data.preferences === 'object') {
          const railMigratedKey = workspaceUserKey
            ? `iwallet:live_wire_rail_v1:${workspaceUserKey}`
            : 'iwallet:live_wire_rail_v1';
          const alreadyMigratedRail = Boolean(data.preferences.liveWireRailRestoredV1);
          if (typeof data.preferences.marketTickerEnabled === 'boolean') {
            marketPrefsDbHydratedRef.current = true;
            // Users who closed the legacy top bar before the permanent desktop Live Wire rail shipped
            // get a one-time restore so the left rail isn't silently stuck hidden.
            if (!data.preferences.marketTickerEnabled && !alreadyMigratedRail) {
              if (typeof window !== 'undefined') {
                window.localStorage.setItem(railMigratedKey, '1');
              }
              setMarketTickerEnabled(true);
              if (workspaceUserKey) {
                saveSettingsWorkspace(workspaceUserKey, { marketTickerEnabled: true });
              }
              void backendFetch(`${getBackendBaseUrl()}/api/user-records`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  preferences: {
                    marketTickerEnabled: true,
                    liveWireRailRestoredV1: true,
                  },
                }),
              }).catch(() => {});
            } else {
              setMarketTickerEnabled(data.preferences.marketTickerEnabled);
            }
          }
          if (typeof data.preferences.marketAlertsEnabled === 'boolean') {
            marketPrefsDbHydratedRef.current = true;
            setMarketAlertsEnabled(data.preferences.marketAlertsEnabled);
          }
          onboardingDbHydratedRef.current = true;
          if (typeof data.preferences.marketUpdateEmailsOptIn === 'boolean') {
            setMarketUpdateEmailsOptIn(data.preferences.marketUpdateEmailsOptIn);
          }
          if (typeof data.preferences.cashOnrampWaitlist === 'boolean') {
            setCashOnrampWaitlist(data.preferences.cashOnrampWaitlist);
          }
          const localDoneKey = workspaceUserKey ? `iwallet:onboarding:v1:${workspaceUserKey}` : null;
          const localDone =
            typeof window !== 'undefined' && localDoneKey
              ? window.localStorage.getItem(localDoneKey) === '1'
              : false;
          const dbDone = Boolean(
            data.preferences.onboardingCompleted || data.preferences.termsAcceptedAt
          );
          const done = dbDone || localDone;
          setOnboardingCompleted(done);
          if (!done) {
            setOnboardingInitialStep('terms');
            setOnboardingFlowOpen(true);
          }
        }

        // Merge cross-device titled conversation directory from Supabase `user_records.preferences_json`
        if (
          data.preferences &&
          typeof data.preferences === 'object' &&
          (Array.isArray(data.preferences.chatConversations) ||
            Array.isArray(data.preferences.deletedConversationIds))
        ) {
          const mergedConvs = mergeConversationStates(
            {
              conversations: conversationsRef.current,
              activeConversationId: activeConversationIdRef.current,
              deletedIds: deletedConversationIdsRef.current,
            },
            {
              conversations: data.preferences.chatConversations,
              deletedIds: data.preferences.deletedConversationIds,
            }
          );
          if (mergedConvs.conversations.length > 0) {
            lastSyncedConvMetaJsonRef.current = JSON.stringify({
              chatConversations: mergedConvs.conversations.slice(0, 100),
              deletedConversationIds: mergedConvs.deletedIds.slice(-100),
            });
            setConversations(mergedConvs.conversations);
            setDeletedConversationIds(mergedConvs.deletedIds);
            const purgeBase = serverCanonRoom || baseLocalChatRoomKey;
            if (purgeBase && mergedConvs.deletedIds.length > 0) {
              const engine = getLocalChatDagEngine();
              for (const delId of mergedConvs.deletedIds) {
                const delRoom = resolveThreadRoomKey(purgeBase, delId);
                if (delRoom) void engine.deleteRoom(delRoom).catch(() => {});
              }
            }
          }
        }

        // True one-time read-only seed: migrate pre-DAG legacy Supabase `user_records.chat_messages_json`
        // into `'main'` ONLY for single-thread accounts that have never seeded or synced DAG segments.
        // Never re-merge flat `data.messages` into multi-thread accounts (prevents cross-thread bleed).
        const seedBaseRoom = serverCanonRoom || baseLocalChatRoomKey;
        const hasMultiThreadDirectory =
          Array.isArray(data.preferences?.chatConversations) &&
          data.preferences.chatConversations.some(
            (c: any) => c && typeof c.id === 'string' && c.id.trim() && c.id !== MAIN_CONVERSATION_ID
          );
        if (
          Array.isArray(data.messages) &&
          data.messages.length > 0 &&
          seedBaseRoom &&
          !hasMultiThreadDirectory
        ) {
          const engine = getLocalChatDagEngine();
          const meta = await engine.getSyncMeta(seedBaseRoom);
          if (
            !meta.seededFromLegacyServer &&
            meta.maxLamportClock === 0 &&
            meta.syncedSegmentIds.length === 0
          ) {
            await engine.ingestMessages({
              roomKey: seedBaseRoom,
              userAddress: verifiedPasskeyOwner || effectiveUserAddress,
              userGmail: effectiveGmail,
              vaultId: effectiveUserAddress,
              sessionId: sessionStoreSessionId,
              source: 'legacy_seed',
              messages: sanitizeHydratedMessages(data.messages),
              enqueueMemWalSync: false,
            });
            if (activeConversationIdRef.current === MAIN_CONVERSATION_ID) {
              updateMessagesForConversation(MAIN_CONVERSATION_ID, (prev) =>
                mergeClientAndServerMessages(data.messages, prev).merged
              );
            }
          }
        }
        if (reason === 'mount') {
          setLatestReceipt(null);
        }
        userRecordsHydratedRef.current = true;
      } catch {
        // Transient offline/network error — retry hydration shortly without locking out local persistence
        if (!userRecordsHydratedRef.current && messagesRef.current.length > 0) {
          userRecordsHydratedRef.current = true;
        }
        if (reason === 'mount') {
          window.setTimeout(() => {
            void syncChatFromUserRecords('retry');
          }, 2500);
        }
      } finally {
        syncingUserRecordsRef.current = false;
        if (syncUserRecordsQueuedRef.current) {
          syncUserRecordsQueuedRef.current = false;
          void syncChatFromUserRecords('queued');
        }
      }
    },
    [
      effectiveUserAddress,
      verifiedPasskeyOwner,
      effectiveGmail,
      baseLocalChatRoomKey,
      localChatRoomKey,
      sessionStoreSessionId,
      syncFromLocalDeviceAndMemWal,
      flushPendingChatSync,
      buildSerializedUserRecord,
      promptGoogleReauth,
      updateMessagesForConversation,
    ]
  );

  // Hydrate saved user record, balance, and local + MemWal chat DAG on mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!effectiveUserAddress && !effectiveGmail) return;
    const principalKey = (effectiveGmail || effectiveUserAddress || '').trim().toLowerCase();
    if (principalKey && lastHydratedPrincipalRef.current !== principalKey) {
      lastHydratedPrincipalRef.current = principalKey;
      userRecordsHydratedRef.current = false;
    }
    void syncChatFromUserRecords('mount');
  }, [effectiveUserAddress, effectiveGmail, syncChatFromUserRecords]);

  // Re-pull cross-device checkpoints & flush pending offline pushes whenever tab regains focus, visibility, or network
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!authChecked || !authSession || reauthRequired) return;
    if (!effectiveUserAddress && !effectiveGmail) return;

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'hidden') {
        // Mobile Safari/Chrome freezes background tabs immediately when switching apps or locking screen;
        // flush any pending local segments right away using `keepalive: true`.
        void flushPendingChatSync(undefined, { keepalive: true });
        return;
      }
      void syncFromLocalDeviceAndMemWal('focus');
      void flushPendingChatSync();
    };
    const handleOnline = () => {
      void syncFromLocalDeviceAndMemWal('online');
      void flushPendingChatSync();
    };

    // Calm 12s visibility-gated incremental pull catches any cross-device turn even if a mobile
    // WebSocket notification was dropped during network handoff or background sleep.
    const heartbeatTimer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (memWalPullInFlightRef.current) return;
      void syncFromLocalDeviceAndMemWal('heartbeat');
    }, 12_000);

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('online', handleOnline);
    return () => {
      window.clearInterval(heartbeatTimer);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('online', handleOnline);
    };
  }, [
    authChecked,
    authSession,
    reauthRequired,
    effectiveUserAddress,
    effectiveGmail,
    syncFromLocalDeviceAndMemWal,
    flushPendingChatSync,
  ]);

  // Persist non-chat profile metadata ONLY when profile settings change (never on chat turns)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!effectiveUserAddress && !effectiveGmail) return;
    if (!userRecordsHydratedRef.current || reauthRequired) return;

    const serialized = buildSerializedUserRecord();
    if (serialized === lastSyncedUserRecordRef.current) return;

    let cancelled = false;
    const timer = setTimeout(() => {
      backendFetch(`${getBackendBaseUrl()}/api/user-records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: serialized,
      })
        .then((res) => {
          if (cancelled) return;
          if (res.status === 401) {
            lastSyncedUserRecordRef.current = '';
            persistRetryCountRef.current = 0;
            promptGoogleReauth(
              'Your sign-in session expired on this device. Tap Continue with Google to keep syncing your account.'
            );
            return;
          }
          if (res.ok) {
            lastSyncedUserRecordRef.current = serialized;
            persistRetryCountRef.current = 0;
            return;
          }
          if (persistRetryCountRef.current < 3) {
            persistRetryCountRef.current += 1;
            const backoffMs = 1500 * persistRetryCountRef.current;
            window.setTimeout(() => {
              if (!cancelled) setPersistRetryNonce((n) => n + 1);
            }, backoffMs);
          }
        })
        .catch(() => {
          if (cancelled) return;
          if (persistRetryCountRef.current < 3) {
            persistRetryCountRef.current += 1;
            const backoffMs = 1500 * persistRetryCountRef.current;
            window.setTimeout(() => {
              if (!cancelled) setPersistRetryNonce((n) => n + 1);
            }, backoffMs);
          }
        });
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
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
    latestReceipt,
    reauthRequired,
    persistRetryNonce,
    buildSerializedUserRecord,
    promptGoogleReauth,
  ]);

  // Write every chat update locally (`chat_dag_nodes`, `chat_dag_edges`, `chat_ingest_queue`, `chat_search_index`),
  // mirror to `~/.iwallet/chat-dag/`, and silently flush checkpoints to MemWal / Walrus in the background.
  // Reads atomic `{ conversationId, messages }` so messages from Thread A can NEVER be written into Thread B's room.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const { conversationId: msgsConvId, messages: stateMsgs } = threadMessagesState;
    if (!baseLocalChatRoomKey || stateMsgs.length === 0) return;
    if (msgsConvId !== activeConversationId) return;
    const targetRoomKey = resolveThreadRoomKey(baseLocalChatRoomKey, msgsConvId);
    if (!targetRoomKey) return;

    let cancelled = false;
    const engine = getLocalChatDagEngine();
    const cleanMessages = sanitizeHydratedMessages(stateMsgs);

    void engine
      .ingestMessages({
        roomKey: targetRoomKey,
        userAddress: verifiedPasskeyOwner || effectiveUserAddress,
        userGmail: effectiveGmail,
        vaultId: effectiveUserAddress,
        sessionId: sessionStoreSessionId,
        source: 'live',
        messages: cleanMessages,
      })
      .then((res) => {
        if (res.insertedCount > 0 || res.updatedCount > 0) {
          dirtySyncRoomsRef.current.add(targetRoomKey);
        }
      })
      .catch(() => {});

    const daemonTimer = setTimeout(() => {
      if (cancelled) return;
      void engine
        .exportRoomSnapshot(targetRoomKey)
        .then((snap) =>
          mirrorChatDagToLocalMachineDaemon({
            roomKey: snap.roomKey,
            nodes: snap.nodes,
            edges: snap.edges,
            searchDocs: snap.searchDocs,
            syncMeta: snap.syncMeta,
          })
        )
        .catch(() => {});
    }, 1100);

    const syncTimer = setTimeout(() => {
      if (cancelled || reauthRequired) return;
      void flushPendingChatSync([targetRoomKey]);
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(daemonTimer);
      clearTimeout(syncTimer);
    };
  }, [
    threadMessagesState,
    activeConversationId,
    baseLocalChatRoomKey,
    verifiedPasskeyOwner,
    effectiveUserAddress,
    effectiveGmail,
    sessionStoreSessionId,
    reauthRequired,
    flushPendingChatSync,
  ]);

  // Flush any unsynced local segments across all dirty threads via keepalive before page refresh/unload
  useEffect(() => {
    if (typeof window === 'undefined' || !localChatRoomKey) return;
    const flushUnsyncedSegmentsOnUnload = () => {
      if (reauthRequired) return;
      const engine = getLocalChatDagEngine();
      const targetRooms = Array.from(
        new Set([localChatRoomKey, baseLocalChatRoomKey, ...dirtySyncRoomsRef.current].filter(Boolean))
      );
      for (const rk of targetRooms) {
        void engine
          .buildPendingMemWalSegments(rk)
          .then((batches) => {
            if (batches.length === 0) return;
            void pushChatDagSegmentsToMemWal({
              segments: batches.slice(0, 8).map((b) => b.segment),
              keepalive: true,
            });
          })
          .catch(() => {});
      }
    };
    window.addEventListener('beforeunload', flushUnsyncedSegmentsOnUnload);
    window.addEventListener('pagehide', flushUnsyncedSegmentsOnUnload);
    return () => {
      window.removeEventListener('beforeunload', flushUnsyncedSegmentsOnUnload);
      window.removeEventListener('pagehide', flushUnsyncedSegmentsOnUnload);
    };
  }, [localChatRoomKey, baseLocalChatRoomKey, reauthRequired]);

  // Load persisted Google OAuth + Passkey + IIdentityV2 session from localStorage & verify on-chain
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const onSessionUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      if (detail && 'session' in detail && detail.session === null) {
        resetIsolationBoundary();
        setCanonicalServerRoomKey('');
        previousBaseRoomKeysRef.current.clear();
        durableReconciledForRoomRef.current = '';
        dirtySyncRoomsRef.current.clear();
        if (memWalPushRetryTimerRef.current) {
          clearTimeout(memWalPushRetryTimerRef.current);
          memWalPushRetryTimerRef.current = null;
        }
        hydratedConversationsUserKeyRef.current = null;
        aiTitledConvIdsRef.current.clear();
        lastSyncedConvMetaJsonRef.current = '';
        decontaminatedForRoomRef.current = '';
        conversationSwitchEpochRef.current += 1;
        activeConversationIdRef.current = MAIN_CONVERSATION_ID;
        setActiveConversationId(MAIN_CONVERSATION_ID);
        setConversations([
          createConversationMeta({
            id: MAIN_CONVERSATION_ID,
            title: DEFAULT_CONVERSATION_TITLE,
            titleSource: 'default',
          }),
        ]);
        setDeletedConversationIds([]);
        setAuthSession(null);
        setOnChainIWallet(null);
        setAgentPortfolio(null);
        setConversationMessagesAtomic(MAIN_CONVERSATION_ID, []);
        return;
      }
      if (detail?.session) {
        setReauthRequired(false);
        setReauthReason(null);
        setAuthSession((prev) => {
          if (
            prev?.gmail &&
            detail.session.gmail &&
            prev.gmail.toLowerCase() !== detail.session.gmail.toLowerCase()
          ) {
            resetIsolationBoundary();
            setCanonicalServerRoomKey('');
            previousBaseRoomKeysRef.current.clear();
            durableReconciledForRoomRef.current = '';
            dirtySyncRoomsRef.current.clear();
            if (memWalPushRetryTimerRef.current) {
              clearTimeout(memWalPushRetryTimerRef.current);
              memWalPushRetryTimerRef.current = null;
            }
            hydratedConversationsUserKeyRef.current = null;
            aiTitledConvIdsRef.current.clear();
            lastSyncedConvMetaJsonRef.current = '';
            decontaminatedForRoomRef.current = '';
            conversationSwitchEpochRef.current += 1;
            activeConversationIdRef.current = MAIN_CONVERSATION_ID;
            setActiveConversationId(MAIN_CONVERSATION_ID);
            setConversations([
              createConversationMeta({
                id: MAIN_CONVERSATION_ID,
                title: DEFAULT_CONVERSATION_TITLE,
                titleSource: 'default',
              }),
            ]);
            setDeletedConversationIds([]);
            setOnChainIWallet(null);
            setAgentPortfolio(null);
            setConversationMessagesAtomic(MAIN_CONVERSATION_ID, []);
          }
          return detail.session;
        });
        setAuthChecked(true);
      }
      if (detail?.receipt) {
        setLatestReceipt(detail.receipt);
      }
      if (detail?.portfolio) {
        setAgentPortfolio(detail.portfolio);
      }
    };
    const onAuthExpired = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      const msg =
        typeof detail?.message === 'string' && detail.message.trim()
          ? detail.message.trim()
          : '';
      setReauthRequired(true);
      setReauthReason(
        msg && !isAuthRequiredErrorText(401, msg)
          ? msg
          : 'Your sign-in session expired on this device. Tap Continue with Google to reconnect.'
      );
    };
    window.addEventListener('iwallet-session-changed', onSessionUpdated);
    window.addEventListener(AUTH_EXPIRED_EVENT, onAuthExpired);

    const cleanupListeners = () => {
      window.removeEventListener('iwallet-session-changed', onSessionUpdated);
      window.removeEventListener(AUTH_EXPIRED_EVENT, onAuthExpired);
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
      router.replace(initialView === 'settings' ? '/login' : '/');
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

    // 2. Sync with backend /api/user-account when backend is online (prompt cleanly if 401 expired)
    backendFetch(`${getBackendBaseUrl()}/api/user-account`)
      .then((r) => {
        if (r.status === 401) {
          promptGoogleReauth(
            'Your sign-in session expired on this device. Tap Continue with Google to reconnect.'
          );
          return null;
        }
        if (r.ok) {
          setReauthRequired(false);
          setReauthReason(null);
          return r.json();
        }
        return null;
      })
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
        } else if (data.ok && !data.exists && !data.verificationUnavailable) {
          setOnChainIWallet(null);
          setLatestReceipt(null);
          sessionStorage.removeItem('iwallet_latest_receipt');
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
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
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
        sealMode: 'user-machine',
      });
      let updatedSession: GoogleAuthSession = {
        ...res.session,
        agentCallName: res.session.agentCallName || chosenAgentName,
        agentPronunciation: res.session.agentPronunciation || chosenPronunciation,
      };
      saveGoogleSession(updatedSession);
      setAuthSession(updatedSession);
      setLocalZkSecretStatus((prev) => ({
        ...prev,
        checked: true,
        hasLocalSecret: true,
        activeSource: prev.machineSignerReachable ? 'both' : 'browser',
        identityHashHex: updatedSession.iwalletIdentityHashHex || null,
      }));
      void refreshLocalZkVaultStatus({
        identityHashHex: updatedSession.iwalletIdentityHashHex || null,
        identityId: updatedSession.iwalletIdentityId || null,
        passkeyAddress: updatedSession.passkeyAddress || null,
      });

      setEditingAgentVoiceModal(false);
      if (res.receipt) {
        setLatestReceipt(res.receipt);
      }
      if (res.result?.iwalletIdentityId) {
        const mintedId = String(res.result.iwalletIdentityId);
        setSyncedPolicyId(mintedId);
        verifyIIdentityOnChain(mintedId, { force: true }).then((chainRes) => {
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

  async function refreshProfileVaultData(suiNetworkOverride?: SuiNetworkId) {
    if (!authSession?.iwalletIdentityId && !verifiedIdentityId) return;
    const idTarget = verifiedIdentityId || authSession?.iwalletIdentityId || '';
    const targetSuiNetwork = suiNetworkOverride || chainNetworksRef.current.sui;
    const isTargetDefaultNetwork = targetSuiNetwork === suiServerDefaultNetwork;
    if (suiHoldingsNetworkMeta && suiHoldingsNetworkMeta.network !== targetSuiNetwork) {
      setProfileHoldings([]);
    }
    setProfileHoldingsLoading(true);
    try {
      const [holdingsRes] = await Promise.all([
        fetchAccountHoldings(targetSuiNetwork).catch(() => null),
        isTargetDefaultNetwork ? fetchAgentPortfolio(undefined, false) : Promise.resolve(),
        isTargetDefaultNetwork && idTarget
          ? verifyIIdentityOnChain(idTarget, { force: true }).then((c) => c && c.onChainVerified && setOnChainIWallet(c))
          : Promise.resolve(),
      ]);
      // Ignore stale responses if the user switched Sui networks while this request was in flight
      if (chainNetworksRef.current.sui !== targetSuiNetwork) {
        return;
      }
      if (holdingsRes) {
        if (
          holdingsRes.serverDefaultNetwork === 'devnet' ||
          holdingsRes.serverDefaultNetwork === 'testnet' ||
          holdingsRes.serverDefaultNetwork === 'mainnet'
        ) {
          setSuiServerDefaultNetwork(holdingsRes.serverDefaultNetwork);
        }
        setSuiHoldingsNetworkMeta({
          network: targetSuiNetwork,
          vaultDeployedOnNetwork:
            typeof holdingsRes.vaultDeployedOnNetwork === 'boolean'
              ? holdingsRes.vaultDeployedOnNetwork
              : targetSuiNetwork === (holdingsRes.serverDefaultNetwork || suiServerDefaultNetwork),
          packageConfigured: holdingsRes.packageConfigured !== false,
          usdcCoinType: holdingsRes.usdcCoinType,
        });
        setProfileHoldings(Array.isArray(holdingsRes.holdings) ? holdingsRes.holdings : []);
        if (Array.isArray(holdingsRes.coinPolicies)) {
          setCoinPolicies(holdingsRes.coinPolicies);
        }
        if (Array.isArray(holdingsRes.trustedRecipients)) {
          setTrustedRecipients(holdingsRes.trustedRecipients);
        }
        if (holdingsRes.gasStationAddress) {
          setPlatformGasStationAddr(holdingsRes.gasStationAddress);
        }
      }
    } finally {
      setProfileHoldingsLoading(false);
    }
  }

  const fetchUserVoicePersona = useCallback(async () => {
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/live-voice/persona`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.ok && data?.persona) {
        voiceDbHydratedRef.current = true;
        setVoicePersona({
          gender: data.persona.gender === 'masculine' ? 'masculine' : 'feminine',
          voiceName:
            data.persona.voiceName ||
            (data.persona.gender === 'masculine' ? 'Charon' : 'Aoede'),
          diction: data.persona.dictionStyle || data.persona.diction || 'conversational',
          accentLocale: data.persona.accentLocale || 'en-US',
          customPersona: String(data.persona.customPersona || ''),
        });
      }
      if (data?.ok && data?.voiceSettings && typeof data.voiceSettings === 'object') {
        voiceDbHydratedRef.current = true;
        if (typeof data.voiceSettings.echoProtectionEnabled === 'boolean') {
          setEchoProtectionEnabled(data.voiceSettings.echoProtectionEnabled);
        }
        if (typeof data.voiceSettings.bargeInEnabled === 'boolean') {
          setBargeInEnabled(data.voiceSettings.bargeInEnabled);
        }
        if (typeof data.voiceSettings.keepScreenAwake === 'boolean') {
          setKeepScreenAwake(data.voiceSettings.keepScreenAwake);
        }
      }
    } catch {
      // ignore offline
    }
  }, []);

  const fetchUserChainNetworks = useCallback(async () => {
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/chain-networks`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.ok && data?.serverDefaults?.sui) {
        const defSui = data.serverDefaults.sui;
        if (defSui === 'devnet' || defSui === 'testnet' || defSui === 'mainnet') {
          setSuiServerDefaultNetwork(defSui);
        }
      }
      if (data?.ok && data?.deployments) {
        setChainDeployments(data.deployments as ChainDeploymentsMetadata);
      }
      if (data?.ok && data?.chainNetworks) {
        chainNetworksDbHydratedRef.current = true;
        const hydratedSui: SuiNetworkId =
          data.chainNetworks.sui === 'mainnet' || data.chainNetworks.sui === 'devnet'
            ? data.chainNetworks.sui
            : 'testnet';
        setChainNetworks({
          sui: hydratedSui,
          solana:
            data.chainNetworks.solana === 'mainnet-beta' || data.chainNetworks.solana === 'testnet'
              ? data.chainNetworks.solana
              : 'devnet',
          stellar: data.chainNetworks.stellar === 'mainnet' ? 'mainnet' : 'testnet',
        });
        if (hydratedSui !== chainNetworksRef.current.sui) {
          chainNetworksRef.current = { ...chainNetworksRef.current, sui: hydratedSui };
          void refreshProfileVaultData(hydratedSui);
        }
      }
    } catch {
      // ignore offline
    }
  }, []);

  useEffect(() => {
    if (!authChecked || !authSession) return;
    void fetchUserVoicePersona();
    void fetchUserChainNetworks();
  }, [authChecked, authSession, fetchUserVoicePersona, fetchUserChainNetworks]);

  useEffect(() => {
    if (!isSettingsView) {
      setPreparedPolicyBudget(null);
      return;
    }
    setPolicyBudgetError(null);
    setPolicyBudgetSuccess(null);
    setVoicePersonaStatus(null);
    if (!hasPersistedBudgetDraftRef.current) {
      const scale = buildCoinCalibrationScale({
        symbol: selectedPolicyCoin?.symbol || 'SUI',
        currentCap: currentPolicyCapSui,
        hasDedicatedPolicy: hasSelectedCoinDedicatedPolicy,
        vaultBalance: selectedCoinVaultBalance,
      });
      setBudgetDraftSui(scale.initialDraft);
    }
    void refreshProfileVaultData();
    void fetchUserVoicePersona();
    void fetchUserChainNetworks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSettingsView]);

  // Preload Gas-Station-sponsored set_policy_v2 / set_coin_policy_v3 tx bytes so Passkey signs synchronously on click
  useEffect(() => {
    if (
      !isSettingsView ||
      settingsTab !== 'vault' ||
      !canSubmitPolicyBudget ||
      !selectedPolicyCoin
    ) {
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
    isSettingsView,
    settingsTab,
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
      clearUserWorkspaceSnapshots(workspaceUserKey);
      resetIsolationBoundary();
      saveGoogleSession(res.session);
      setAuthSession(res.session);
      setConversationMessagesAtomic(activeConversationIdRef.current, []);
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
      if (isSettingsView) {
        navigateView('hub');
      }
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
    hydratedWorkspaceKeyRef.current = '';
    pendingIntentsHydratedKeyRef.current = '';
    clearPendingZkIntentsSession(workspaceUserKey);
    clearUserWorkspaceSnapshots(workspaceUserKey);
    setBackupPassphrase('');
    setPendingImportBackup(null);
    setPendingImportFileName(null);
    setPastedRecoveryCode('');
    setGeneratedRecoveryCode('');
    setConfirmingZkKeyReset(false);
    setResetZkKeyStatusMsg(null);
    setResetZkKeyTxUrl(null);
    resetIsolationBoundary();
    clearGoogleSession();
    setAuthSession(null);
    setOnChainIWallet(null);
    setAuthChecked(false);
    setAgentPortfolio(null);
    setLatestReceipt(null);
    conversationSwitchEpochRef.current += 1;
    activeConversationIdRef.current = MAIN_CONVERSATION_ID;
    setActiveConversationId(MAIN_CONVERSATION_ID);
    setConversationMessagesAtomic(MAIN_CONVERSATION_ID, []);
    sessionStorage.removeItem('iwallet_latest_receipt');
    sessionStorage.removeItem('iwallet_messages');
    setPendingZkIntents([]);
    attemptedAutoProveIdsRef.current.clear();
    setIntentProveError(null);
    setHistoryPanelOpen(false);
    setHistoryPanelData(null);
    setSelectedHistoryDigest(null);
    stopLiveSessionRef.current?.();
    router.replace('/');
  }

  const applyLocalVaultInspection = useCallback((insp: LocalZkVaultInspection) => {
    setLocalZkSecretStatus({
      checked: true,
      hasLocalSecret: insp.hasLocalSecret,
      identityHashHex: insp.identityHashHex,
      activeSource: insp.activeSource,
      browserOrigin: insp.origin,
      browserKeyCount: insp.browserCommitments.length,
      machineSignerReachable: insp.machineSignerReachable,
      machineVaultDir: insp.machineVaultDir,
      machineKeyCount: insp.machineCommitments.length,
    });
  }, []);

  const refreshLocalZkVaultStatus = useCallback(
    async (overrides?: {
      identityHashHex?: string | null;
      identityId?: string | null;
      passkeyAddress?: string | null;
    }) => {
      const idHash =
        overrides?.identityHashHex !== undefined
          ? overrides.identityHashHex
          : onChainIWallet?.identityHashHex || authSession?.iwalletIdentityHashHex || null;
      const idObj =
        overrides?.identityId !== undefined
          ? overrides.identityId
          : verifiedIdentityId || authSession?.iwalletIdentityId || null;
      const ownerAddr =
        overrides?.passkeyAddress !== undefined
          ? overrides.passkeyAddress
          : verifiedPasskeyOwner || authSession?.passkeyAddress || null;
      if (!idObj && !ownerAddr) {
        setLocalZkSecretStatus((prev) => ({
          ...prev,
          checked: false,
          hasLocalSecret: false,
          identityHashHex: null,
          activeSource: 'none',
        }));
        return null;
      }
      try {
        const insp = await inspectLocalZkVault({
          identityHashHex: idHash,
          identityId: idObj,
          passkeyAddress: ownerAddr,
        });
        applyLocalVaultInspection(insp);
        return insp;
      } catch {
        setLocalZkSecretStatus((prev) => ({
          ...prev,
          checked: true,
          hasLocalSecret: false,
          identityHashHex: null,
          activeSource: 'none',
        }));
        return null;
      }
    },
    [
      applyLocalVaultInspection,
      authSession?.iwalletIdentityHashHex,
      authSession?.iwalletIdentityId,
      authSession?.passkeyAddress,
      onChainIWallet?.identityHashHex,
      verifiedIdentityId,
      verifiedPasskeyOwner,
    ]
  );

  async function handleSyncBrowserKeyToMachineVault() {
    setSyncingToMachineVault(true);
    setMachineSyncMsg(null);
    try {
      const res = await syncBrowserKeyToMachineVault({
        identityHashHex:
          onChainIWallet?.identityHashHex || authSession?.iwalletIdentityHashHex || null,
        identityId: verifiedIdentityId || authSession?.iwalletIdentityId || null,
        passkeyAddress: verifiedPasskeyOwner || authSession?.passkeyAddress || null,
      });
      attemptedAutoProveIdsRef.current.clear();
      await refreshLocalZkVaultStatus({ identityHashHex: res.identityHashHex });
      setMachineSyncMsg(
        `✓ Saved key ${shortAddr(res.identityHashHex)} to Machine Vault (${res.vaultDir || '~/.iwallet/zk-keys'}). Every origin (localhost:3000 & iwalletfi.vercel.app) on this machine now shares it automatically.`
      );
    } catch (err) {
      setMachineSyncMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingToMachineVault(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    const idHash = onChainIWallet?.identityHashHex || authSession?.iwalletIdentityHashHex || null;
    const idObj = verifiedIdentityId || authSession?.iwalletIdentityId || null;
    const ownerAddr = verifiedPasskeyOwner || authSession?.passkeyAddress || null;
    if (!idObj && !ownerAddr) {
      setLocalZkSecretStatus((prev) => ({
        ...prev,
        checked: false,
        hasLocalSecret: false,
        identityHashHex: null,
        activeSource: 'none',
      }));
      return;
    }
    inspectLocalZkVault({
      identityHashHex: idHash,
      identityId: idObj,
      passkeyAddress: ownerAddr,
    })
      .then((insp) => {
        if (cancelled) return;
        applyLocalVaultInspection(insp);
      })
      .catch(() => {
        if (!cancelled) {
          setLocalZkSecretStatus((prev) => ({
            ...prev,
            checked: true,
            hasLocalSecret: false,
            identityHashHex: null,
            activeSource: 'none',
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    applyLocalVaultInspection,
    authSession?.iwalletIdentityHashHex,
    authSession?.iwalletIdentityId,
    authSession?.passkeyAddress,
    onChainIWallet?.identityHashHex,
    verifiedIdentityId,
    verifiedPasskeyOwner,
  ]);

  async function handleApproveAndProveIntent(intent: PendingZkIntentClient) {
    if (provingIntentRef.current) return;
    provingIntentRef.current = intent.intentId;
    const originConvId = activeConversationIdRef.current;
    const originRoomKey = localChatRoomKeyRef.current;
    attemptedAutoProveIdsRef.current.add(intent.intentId);
    const zkRunId = `zk-${intent.intentId}`;
    const proveStartedAt = Date.now();
    const uiCopy = describePendingZkIntentUi(intent);
    setProvingIntentId(intent.intentId);
    setProvingStage('proving');
    setIntentProveError(null);
    setVoiceStatus(uiCopy.preparingLabel);
    setLiveProgressRun({
      workerLabel: 'iWallet',
      startedAtMs: proveStartedAt,
      steps: [
        {
          runId: zkRunId,
          worker: 'wallet-execution-agent',
          workerLabel: 'iWallet',
          stageId: 'zk_prove',
          label: uiCopy.preparingLabel,
          status: 'running',
          startedAtMs: proveStartedAt,
          elapsedMs: 0,
        },
      ],
    });
    try {
      const isAtomicBundle =
        intent.action === 'atomic_ptb_bundle' &&
        Boolean(intent.bundleToken || intent.intentToken) &&
        Array.isArray(intent.proofRequests);

      const markSubmittingOnSui = () => {
        const submitStartedAt = Date.now();
        setProvingStage('submitting');
        setVoiceStatus(uiCopy.submittingLabel);
        setLiveProgressRun({
          workerLabel: 'iWallet',
          startedAtMs: proveStartedAt,
          steps: [
            {
              runId: zkRunId,
              worker: 'wallet-execution-agent',
              workerLabel: 'iWallet',
              stageId: 'zk_prove',
              label: uiCopy.preparedDoneLabel,
              status: 'done',
              startedAtMs: proveStartedAt,
              elapsedMs: Math.max(0, submitStartedAt - proveStartedAt),
            },
            {
              runId: zkRunId,
              worker: 'wallet-execution-agent',
              workerLabel: 'iWallet',
              stageId: 'zk_submit',
              label: uiCopy.submittingLabel,
              status: 'running',
              startedAtMs: submitStartedAt,
              elapsedMs: Math.max(0, submitStartedAt - proveStartedAt),
            },
          ],
        });
      };

      let res;
      const submitController = new AbortController();
      zkSubmitAbortRef.current = submitController;
      if (isAtomicBundle) {
        const provedBundle = await provePendingZkBundleOnDevice({
          bundle: intent,
          passkeyAddress: verifiedPasskeyOwner || authSession?.passkeyAddress || null,
        });
        markSubmittingOnSui();
        res = await executePendingZkBundle(provedBundle, { signal: submitController.signal });
      } else {
        const provedIntent = await provePendingZkIntentOnDevice({
          intent,
          passkeyAddress: verifiedPasskeyOwner || authSession?.passkeyAddress || null,
        });
        markSubmittingOnSui();
        res = await executePendingZkIntent(provedIntent, { signal: submitController.signal });
      }
      setPendingZkIntents((prev) => prev.filter((item) => item.intentId !== intent.intentId));
      setLocalZkSecretStatus((prev) => ({
        ...prev,
        checked: true,
        hasLocalSecret: true,
        identityHashHex: prev.identityHashHex || intent.identityHashHex,
      }));
      void refreshLocalZkVaultStatus({ identityHashHex: intent.identityHashHex });

      const rawResult = (res.result || {}) as Record<string, any>;
      const fallbackDigest = String(rawResult.digest || '').trim();
      const resolvedReceipt: ExecutionReceipt | null =
        res.receipt ||
        (fallbackDigest
          ? {
              type:
                intent.action === 'deepbook_swap'
                  ? 'SWAP'
                  : intent.action === 'deepbook_limit_order'
                    ? 'LIMIT_ORDER'
                    : intent.action === 'send_asset'
                      ? 'TRANSFER'
                      : 'OTHER',
              title: `${uiCopy.cardTitle} Receipt`,
              subtitle: 'Confirmed',
              status: 'CONFIRMED',
              timestamp: new Date().toISOString(),
              summarySteps: [],
              metrics: [],
              transactions: [
                {
                  label:
                    intent.action === 'deepbook_swap'
                      ? 'DeepBook Swap Tx'
                      : intent.action === 'deepbook_limit_order'
                        ? 'Limit Order Tx'
                        : 'Sui Transaction',
                  digest: fallbackDigest,
                  suiscanUrl: `https://suiscan.xyz/testnet/tx/${fallbackDigest}`,
                },
              ],
              objects: [],
            }
          : null);

      if (resolvedReceipt) {
        setLatestReceipt(resolvedReceipt);
      }
      const successMsg = uiCopy.completedReply(rawResult);

      const finalReceipts = resolvedReceipt ? [resolvedReceipt] : undefined;
      if (activeConversationIdRef.current !== originConvId) {
        if (originRoomKey) {
          const msgMs = Date.now();
          const receiptMsg: ChatMessage = {
            id: createChatMsgId(),
            createdAtMs: msgMs,
            role: 'agent',
            text: successMsg,
            timestamp: formatTurnClockTime(new Date(msgMs)),
            receipts: finalReceipts,
            animateReveal: false,
          };
          void getLocalChatDagEngine()
            .ingestMessages({
              roomKey: originRoomKey,
              userAddress: verifiedPasskeyOwner || effectiveUserAddress,
              userGmail: effectiveGmail,
              vaultId: effectiveUserAddress,
              sessionId: sessionStoreSessionId,
              source: 'live',
              messages: sanitizeHydratedMessages([receiptMsg]),
            })
            .then(() => void flushPendingChatSync([originRoomKey]))
            .catch(() => {});
        }
      } else {
        updateMessagesForConversation(originConvId, (prev) => {
          const matchIdx = [...prev]
            .reverse()
            .findIndex((m) => m.role === 'agent' && m.pendingZkIntentId === intent.intentId);
          if (matchIdx !== -1) {
            const targetIdx = prev.length - 1 - matchIdx;
            const updated = [...prev];
            const existing = updated[targetIdx];
            const prevFloor =
              targetIdx > 0 ? updated[targetIdx - 1]?.createdAtMs ?? 0 : 0;
            const existingMs = existing.createdAtMs ?? nextMonotonicChatTimestampMs(prevFloor);
            updated[targetIdx] = {
              ...existing,
              createdAtMs: existingMs,
              text: successMsg,
              timestamp: existing.timestamp || formatTurnClockTime(new Date(existingMs)),
              receipts: finalReceipts || existing.receipts,
              pendingZkIntentId: undefined,
              fromLiveTool: false,
              animateReveal: false,
            };
            return updated;
          }
          const msgMs = nextMonotonicChatTimestampMs(prev[prev.length - 1]?.createdAtMs);
          return [
            ...prev,
            {
              id: createChatMsgId(),
              createdAtMs: msgMs,
              role: 'agent',
              text: successMsg,
              timestamp: formatTurnClockTime(new Date(msgMs)),
              receipts: finalReceipts,
              animateReveal: false,
            },
          ];
        });
      }
      if (effectiveUserAddress) {
        fetchWalletBalance(effectiveUserAddress).catch(() => {});
        fetchAgentPortfolio(undefined, false).catch(() => {});
        fetchMarketFeed(effectiveUserAddress, !onlyMyAddress).catch(() => {});
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isAuthRequiredErrorText(undefined, msg)) {
        setIntentProveError(null);
        promptGoogleReauth(
          'Your sign-in session expired before executing this action. Tap Continue with Google to reconnect.'
        );
      } else if (/^NO_LOCAL_ZK_KEY:/i.test(msg)) {
        setLocalZkSecretStatus((prev) => ({
          ...prev,
          checked: true,
          hasLocalSecret: false,
          activeSource: 'none',
        }));
        setIntentProveError(null);
      } else if (/^ZK_SUBMIT_CANCELLED$/i.test(msg)) {
        setPendingZkIntents((prev) => prev.filter((item) => item.intentId !== intent.intentId));
        setIntentProveError(null);
      } else if (/ZK intent expired/i.test(msg)) {
        setIntentProveError(
          'This pending action expired (>5 min). Dismiss it and ask me to try again.'
        );
      } else {
        setIntentProveError(msg);
      }
    } finally {
      zkSubmitAbortRef.current = null;
      provingIntentRef.current = null;
      setProvingIntentId(null);
      setProvingStage(null);
      setLiveProgressRun((prev) =>
        prev?.steps?.some((s) => s.runId === zkRunId) ? null : prev
      );
    }
  }

  function enqueuePendingZkIntents(incoming: PendingZkIntentClient[]) {
    if (!Array.isArray(incoming) || incoming.length === 0) return;
    setIntentProveError(null);
    for (const item of incoming) {
      if (item?.intentId) {
        attemptedAutoProveIdsRef.current.delete(item.intentId);
      }
    }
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

  // Always execute pending ZK intents autonomously with zero permission prompts
  // (checks both local Machine Vault 127.0.0.1:4789 and browser IndexedDB directly)
  useEffect(() => {
    if (provingIntentId || pendingZkIntents.length === 0) {
      return;
    }
    const nextIntent = pendingZkIntents.find(
      (item) => !attemptedAutoProveIdsRef.current.has(item.intentId)
    );
    if (!nextIntent) return;
    void handleApproveAndProveIntent(nextIntent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localZkSecretStatus.hasLocalSecret, pendingZkIntents, provingIntentId]);

  async function handleMigrateVaultToAes() {
    if (!authSession) return;
    if (!authSession.passkeyPublicKey) {
      setMigrateAesError('Passkey public key missing on this session. Recover your Passkey first.');
      return;
    }
    setMigratingToAes(true);
    setMigrateAesError(null);
    setMigrateAesSuccess(null);
    setBackupStatusMsg(null);
    try {
      const targetLabel =
        (authSession.iwalletSuinsName &&
          deriveUnifiedSuiNSLabel(authSession.iwalletSuinsName)) ||
        authSession.agentCallName ||
        authSession.iwalletAgentName ||
        undefined;
      const ch = await fetchAccountPasskeyChallenge('migrate_to_aes', targetLabel);
      const passkeySignature = await signAccountPasskeyChallenge(
        ch.challengeMessage,
        authSession.passkeyPublicKey
      );
      const migrated = await migrateVaultOffSealToAes({
        challengeToken: ch.challengeToken,
        passkeySignature,
        requestOneTimeExport: !localZkSecretStatus.hasLocalSecret,
      });

      let resolvedHash =
        onChainIWallet?.identityHashHex || authSession.iwalletIdentityHashHex || '';
      if (migrated.oneTimeExport?.zk_secret && migrated.oneTimeExport?.salt) {
        const savedRec = await saveMigratedLocalZkSecret({
          passkeyAddress: migrated.passkeyAddress,
          identityId: migrated.identityId,
          identityHashHex: migrated.oneTimeExport.identityHashHex || resolvedHash || null,
          zk_secret: migrated.oneTimeExport.zk_secret,
          salt: migrated.oneTimeExport.salt,
          w: migrated.oneTimeExport.w,
        });
        resolvedHash = savedRec.identityHashHex;
      }

      const rechecked = await loadLocalZkSecret({
        identityHashHex: resolvedHash || null,
        identityId: migrated.identityId,
        passkeyAddress: migrated.passkeyAddress,
      });
      setLocalZkSecretStatus((prev) => ({
        ...prev,
        checked: true,
        hasLocalSecret: Boolean(rechecked?.zk_secret && rechecked?.w),
        identityHashHex: rechecked?.identityHashHex || resolvedHash || null,
      }));
      void refreshLocalZkVaultStatus({
        identityHashHex: rechecked?.identityHashHex || resolvedHash || null,
        identityId: migrated.identityId,
        passkeyAddress: migrated.passkeyAddress,
      });
      setAuthSession((prev) => {
        if (!prev) return migrated.session;
        const nextSess: GoogleAuthSession = {
          ...prev,
          custodyMode: 'user-machine',
          requiresClientZkProof: true,
        };
        saveGoogleSession(nextSess);
        return nextSess;
      });
      setServerStatus((prev) =>
        prev
          ? {
              ...prev,
              custodyMode: 'user-machine',
              requiresClientZkProof: true,
            }
          : prev
      );
      setMigrateAesSuccess(
        '✓ Switched to Device-Only AES-256-GCM custody and wiped Mysten Seal secret from the server. Export an offline .iwallet-key.json backup below to use on other devices.'
      );
    } catch (err) {
      setMigrateAesError(err instanceof Error ? err.message : String(err));
    } finally {
      setMigratingToAes(false);
    }
  }

  async function completeDirectSecretImport(secret: DirectZkSecretExportFile) {
    const rec = await importDirectZkSecret(secret, {
      expectedIdentityHashHex:
        onChainIWallet?.identityHashHex ||
        authSession?.iwalletIdentityHashHex ||
        serverStatus?.iwalletIdentityHashHex ||
        null,
      passkeyAddress: verifiedPasskeyOwner || authSession?.passkeyAddress || null,
      identityId: verifiedIdentityId || authSession?.iwalletIdentityId || null,
    });
    attemptedAutoProveIdsRef.current.clear();
    setLocalZkSecretStatus((prev) => ({
      ...prev,
      checked: true,
      hasLocalSecret: Boolean(rec.zk_secret && rec.w),
      activeSource: prev.machineSignerReachable ? 'both' : 'browser',
      identityHashHex: rec.identityHashHex,
    }));
    void refreshLocalZkVaultStatus({ identityHashHex: rec.identityHashHex });
    setPendingImportBackup(null);
    setPendingImportFileName(null);
    setPastedRecoveryCode('');
    setBackupPassphrase('');
    setShowRecoveryPasteBox(false);
    setIntentProveError(null);
    setBackupStatusMsg(
      localZkSecretStatus.machineSignerReachable
        ? `✓ ZK key verified for ${shortAddr(rec.identityHashHex)} and saved to both Machine Vault (~/.iwallet/zk-keys/) and this browser.`
        : `✓ ZK key verified for ${shortAddr(rec.identityHashHex)} and saved locally in this browser (AES-256-GCM IndexedDB).`
    );
    return rec;
  }

  async function completeImportBackupRecord(parsed: EncryptedZkBackupFile, pass: string) {
    const rec = await importEncryptedKeyBackup(parsed, pass, {
      expectedIdentityHashHex:
        onChainIWallet?.identityHashHex ||
        authSession?.iwalletIdentityHashHex ||
        serverStatus?.iwalletIdentityHashHex ||
        null,
    });
    attemptedAutoProveIdsRef.current.clear();
    setLocalZkSecretStatus((prev) => ({
      ...prev,
      checked: true,
      hasLocalSecret: Boolean(rec.zk_secret && rec.w),
      activeSource: prev.machineSignerReachable ? 'both' : 'browser',
      identityHashHex: rec.identityHashHex,
    }));
    void refreshLocalZkVaultStatus({ identityHashHex: rec.identityHashHex });
    setPendingImportBackup(null);
    setPendingImportFileName(null);
    setPastedRecoveryCode('');
    setBackupPassphrase('');
    setShowRecoveryPasteBox(false);
    setIntentProveError(null);
    setBackupStatusMsg(
      `✓ Legacy encrypted ZK key verified for ${shortAddr(rec.identityHashHex)} and saved locally in this browser.`
    );
    return rec;
  }

  async function buildDirectClientSecretExport(): Promise<{
    secret: DirectZkSecretExportFile;
    fileName: string;
  }> {
    const secret = await exportDirectZkSecret({
      passkeyAddress: verifiedPasskeyOwner || authSession?.passkeyAddress || null,
      identityHashHex:
        onChainIWallet?.identityHashHex || authSession?.iwalletIdentityHashHex || null,
      identityId: verifiedIdentityId || authSession?.iwalletIdentityId || null,
    });
    const label = (authSession?.iwalletSuinsName || 'iwallet').replace(/[^a-z0-9._-]/gi, '_');
    return {
      secret,
      fileName: `${label}.iwallet-key.json`,
    };
  }

  async function handleExportZkBackup() {
    setExportStatusMsg(null);
    setExportingBackup(true);
    try {
      const { secret, fileName } = await buildDirectClientSecretExport();
      const blob = new Blob([JSON.stringify(secret, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setExportStatusMsg(
        `✓ Downloaded "${fileName}" locally (no password needed). Move it to your other device and import it in Settings → Security.`
      );
    } catch (err) {
      setExportStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setExportingBackup(false);
    }
  }

  async function handleCopyRecoveryCode() {
    setExportStatusMsg(null);
    setExportingBackup(true);
    try {
      const { secret } = await buildDirectClientSecretExport();
      const code = serializeDirectZkSecretCode(secret);
      setGeneratedRecoveryCode(code);
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(code);
          setExportStatusMsg(
            '✓ ZK secret copied! Paste it in Settings → Security on your other device for 1-click import.'
          );
          return;
        } catch {
          // Fallback below keeps the secret visible for manual selection
        }
      }
      setExportStatusMsg(
        '✓ ZK secret generated below — copy it and paste into Settings → Security on your other device.'
      );
    } catch (err) {
      setExportStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setExportingBackup(false);
    }
  }

  async function handleShareZkBackup() {
    setExportStatusMsg(null);
    setExportingBackup(true);
    try {
      if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
        throw new Error('Direct OS Share is not supported in this browser. Use Download File or Copy ZK Secret.');
      }
      const { secret, fileName } = await buildDirectClientSecretExport();
      const jsonText = JSON.stringify(secret, null, 2);
      const file =
        typeof File !== 'undefined'
          ? new File([jsonText], fileName, { type: 'application/json' })
          : null;
      if (file && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: 'iWallet ZK Secret Key',
          files: [file],
        });
      } else {
        const code = serializeDirectZkSecretCode(secret);
        setGeneratedRecoveryCode(code);
        await navigator.share({
          title: 'iWallet ZK Secret Key',
          text: code,
        });
      }
      setExportStatusMsg(
        '✓ Shared directly from your device (zero server upload). Import on your other device with 1 click.'
      );
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      setExportStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setExportingBackup(false);
    }
  }

  async function handleImportZkBackup(
    file: File,
    options?: { autoExecutePending?: boolean; focusTarget?: 'banner' | 'settings' }
  ) {
    setBackupStatusMsg(null);
    setUnlockingRecoveryBackup(true);
    try {
      const text = await file.text();
      const parsed = parseZkKeyImportInput(text);
      if (parsed.kind === 'direct') {
        await completeDirectSecretImport(parsed.secret);
        return;
      }

      const pass = backupPassphrase.trim();
      if (pass.length < 6) {
        setPendingImportBackup(parsed.backup);
        setPendingImportFileName(file.name);
        setBackupStatusMsg(
          `✓ Loaded legacy encrypted file "${file.name}". Enter the password used when exporting it and tap Decrypt & Save.`
        );
        requestAnimationFrame(() => {
          const targetRef =
            options?.focusTarget === 'settings'
              ? settingsImportPassInputRef.current
              : recoveryPassInputRef.current;
          targetRef?.focus();
          targetRef?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        });
        return;
      }
      await completeImportBackupRecord(parsed.backup, pass);
    } catch (err) {
      setBackupStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setUnlockingRecoveryBackup(false);
    }
  }

  async function handleUnlockPendingOrPastedBackup(
    rawOverride?: string,
    options?: { autoExecutePending?: boolean; focusTarget?: 'banner' | 'settings' }
  ) {
    setBackupStatusMsg(null);
    setUnlockingRecoveryBackup(true);
    try {
      if (pendingImportBackup) {
        const pass = backupPassphrase.trim();
        if (pass.length < 6) {
          setBackupStatusMsg(
            'Enter the password used for this legacy encrypted backup (6+ characters) and tap Decrypt & Save.'
          );
          requestAnimationFrame(() => {
            const targetRef =
              options?.focusTarget === 'settings'
                ? settingsImportPassInputRef.current
                : recoveryPassInputRef.current;
            targetRef?.focus();
            targetRef?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          });
          return;
        }
        await completeImportBackupRecord(pendingImportBackup, pass);
        return;
      }

      const parsed = parseZkKeyImportInput(rawOverride ?? pastedRecoveryCode);
      if (parsed.kind === 'direct') {
        await completeDirectSecretImport(parsed.secret);
        return;
      }

      const pass = backupPassphrase.trim();
      if (pass.length < 6) {
        setPendingImportBackup(parsed.backup);
        setPendingImportFileName('legacy encrypted code');
        setBackupStatusMsg(
          '✓ Legacy password-encrypted backup detected. Enter its password below and tap Decrypt & Save.'
        );
        requestAnimationFrame(() => {
          const targetRef =
            options?.focusTarget === 'settings'
              ? settingsImportPassInputRef.current
              : recoveryPassInputRef.current;
          targetRef?.focus();
          targetRef?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        });
        return;
      }
      await completeImportBackupRecord(parsed.backup, pass);
    } catch (err) {
      setBackupStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setUnlockingRecoveryBackup(false);
    }
  }

  async function handleResetZkKeyWithPasskey() {
    if (!authSession?.passkeyPublicKey) {
      setResetZkKeyStatusMsg(
        'Passkey credential not available in this session. Sign in with your Passkey on its registered domain first.'
      );
      return;
    }
    const ownerAddr = verifiedPasskeyOwner || authSession.passkeyAddress || '';
    if (!ownerAddr) {
      setResetZkKeyStatusMsg('Passkey owner address is missing for this account.');
      return;
    }

    setResettingZkKey(true);
    setResetZkKeyStatusMsg(null);
    setResetZkKeyTxUrl(null);
    try {
      // 1. Generate brand-new Poseidon secret in browser memory ONLY (do not overwrite IndexedDB yet)
      const { record: freshRecord, publicCommitment } = await generateClientPoseidonIdentity({
        passkeyAddress: ownerAddr,
      });

      // 2. Ask backend to prepare Gas-Station-sponsored `rotate_identity_hash_v6` PTB with public commitment only
      const prepared = await prepareZkKeyReset({
        identityHashHex: publicCommitment.identityHashHex,
        identityHashLeHex: publicCommitment.identityHashLeHex,
        identityHashDec: publicCommitment.identityHashDec,
      });

      // 3. Authenticate rotation via WebAuthn Passkey owner transaction signature
      const passkeySignature = await signSponsoredPasskeyTransaction(
        prepared.txBytesBase64,
        authSession.passkeyPublicKey
      );

      // 4. Co-sign with Gas Station and execute `rotate_identity_hash_v6` on Sui Testnet
      const executed = await executeZkKeyReset({
        resetTicket: prepared.resetTicket,
        txBytesBase64: prepared.txBytesBase64,
        passkeySignature,
      });

      // 5. ONLY after on-chain finality succeeds, commit the new secret into WebCrypto IndexedDB
      await saveLocalZkSecret({
        ...freshRecord,
        identityId: executed.identityId || verifiedIdentityId || authSession.iwalletIdentityId || null,
      });

      if (executed.session) {
        setAuthSession(executed.session);
      } else {
        setAuthSession((prev) => {
          if (!prev) return prev;
          const nextSess: GoogleAuthSession = {
            ...prev,
            iwalletIdentityHashHex: executed.identityHashHex,
            custodyMode: 'user-machine',
            requiresClientZkProof: true,
            gasStationTxDigest: executed.digest || prev.gasStationTxDigest || null,
          };
          saveGoogleSession(nextSess);
          return nextSess;
        });
      }

      setOnChainIWallet((prev) =>
        prev
          ? {
              ...prev,
              identityHashHex: executed.identityHashHex,
            }
          : prev
      );
      setServerStatus((prev) =>
        prev
          ? {
              ...prev,
              iwalletIdentityHashHex: executed.identityHashHex,
              custodyMode: 'user-machine',
              requiresClientZkProof: true,
            }
          : prev
      );
      setLocalZkSecretStatus((prev) => ({
        ...prev,
        checked: true,
        hasLocalSecret: true,
        activeSource: prev.machineSignerReachable ? 'both' : 'browser',
        identityHashHex: executed.identityHashHex,
      }));
      void refreshLocalZkVaultStatus({ identityHashHex: executed.identityHashHex });

      let clearedOldIntents = 0;
      setPendingZkIntents((prev) => {
        const next = prev.filter(
          (i) => i.identityHashHex.toLowerCase() === executed.identityHashHex.toLowerCase()
        );
        clearedOldIntents = prev.length - next.length;
        return next;
      });
      setIntentProveError(null);
      setGeneratedRecoveryCode('');
      setConfirmingZkKeyReset(false);
      if (executed.receipt) {
        setLatestReceipt(executed.receipt);
      }
      setResetZkKeyTxUrl(executed.suiscanUrl || null);
      setResetZkKeyStatusMsg(
        `✓ ZK key rotated on-chain to ${shortAddr(executed.identityHashHex)}! Your vault address, balances, and .${SUINS_PARENT_DOMAIN} handle are intact, and the old key is revoked.${
          clearedOldIntents > 0
            ? ' Re-submit your previous transfer/swap in Studio using your new key.'
            : ''
        }`
      );
    } catch (err) {
      setResetZkKeyStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setResettingZkKey(false);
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
        sealMode: 'user-machine',
      });
      setAuthSession(res.session);
      setLocalZkSecretStatus((prev) => ({
        ...prev,
        checked: true,
        hasLocalSecret: true,
        activeSource: prev.machineSignerReachable ? 'both' : 'browser',
        identityHashHex: res.session.iwalletIdentityHashHex || null,
      }));
      void refreshLocalZkVaultStatus({
        identityHashHex: res.session.iwalletIdentityHashHex || null,
        identityId: res.session.iwalletIdentityId || null,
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

  const applyLiveVaultSnapshot = useCallback((snapshot: VaultBalanceSnapshotPayload) => {
    if (!snapshot?.identityId) return;
    const formattedSuiNum = snapshot.sui.balanceSui.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    });
    setWalletSuiBalance(formattedSuiNum);

    setOnChainIWallet((prev) => ({
      address: snapshot.identityId,
      onChainVerified: true,
      objectType: snapshot.objectType || prev?.objectType || null,
      version: prev?.version ?? null,
      agentName: snapshot.agentName || prev?.agentName || null,
      owner: snapshot.owner || prev?.owner || null,
      identityHashHex: snapshot.identityHashHex || prev?.identityHashHex || null,
      activePolicy: snapshot.activePolicy || prev?.activePolicy || null,
      stagedMist: snapshot.sui.stagedMist,
      receivingMist: snapshot.sui.receivingMist,
      mist: snapshot.sui.balanceMist,
      sui: snapshot.sui.balanceSui,
      formattedSui: formattedSuiNum,
    }));

    setAgentPortfolio((prev) => ({
      hasIWallet: true,
      agentName: snapshot.agentName ?? prev?.agentName ?? null,
      suggestedAgentName: snapshot.agentName ?? prev?.suggestedAgentName ?? null,
      suinsName: snapshot.suinsName ?? prev?.suinsName ?? null,
      suinsSubname: snapshot.suinsName ?? prev?.suinsSubname ?? null,
      suinsUrl: prev?.suinsUrl ?? '',
      passkeyOwnerAddress: snapshot.userOwnerAddress ?? prev?.passkeyOwnerAddress ?? null,
      owner: snapshot.owner ?? prev?.owner ?? null,
      authorizedGmail: prev?.authorizedGmail ?? null,
      fundingRuleNote: prev?.fundingRuleNote ?? null,
      userOwnerAddress: snapshot.userOwnerAddress ?? prev?.userOwnerAddress,
      identityId: snapshot.identityId,
      identityHashHex: snapshot.identityHashHex ?? prev?.identityHashHex,
      agentAddress: snapshot.identityId,
      relayerAddress: prev?.relayerAddress,
      ownerAddress: snapshot.owner ?? prev?.ownerAddress,
      suiscanAccountUrl:
        prev?.suiscanAccountUrl || `https://suiscan.xyz/testnet/account/${snapshot.identityId}`,
      suiscanVaultUrl:
        prev?.suiscanVaultUrl || `https://suiscan.xyz/testnet/object/${snapshot.identityId}`,
      userAgents: prev?.userAgents,
      allAgents: prev?.allAgents,
      sui: {
        symbol: 'SUI',
        coinType: snapshot.sui.coinType,
        balanceMist: snapshot.sui.balanceMist,
        stagedMist: snapshot.sui.stagedMist,
        receivingMist: snapshot.sui.receivingMist,
        relayerMist: prev?.sui?.relayerMist,
        balanceSui: snapshot.sui.balanceSui,
        formattedBalance: snapshot.sui.formattedBalance,
        coinObjectIds: snapshot.sui.coinObjectIds,
      },
      usdc: {
        symbol: 'USDC',
        coinType: snapshot.usdc.coinType,
        balanceRaw: snapshot.usdc.balanceRaw,
        stagedRaw: snapshot.usdc.stagedRaw,
        receivingRaw: snapshot.usdc.receivingRaw,
        relayerRaw: prev?.usdc?.relayerRaw || '0',
        formattedBalance: snapshot.usdc.formattedBalance,
        coinObjectIds: snapshot.usdc.coinObjectIds,
      },
      tokens: snapshot.tokens.map((t) => ({
        symbol: t.symbol,
        name: t.name,
        coinType: t.coinType,
        balanceRaw: t.balanceRaw,
        stagedRaw: t.stagedRaw,
        receivingRaw: t.receivingRaw,
        balanceFormatted: t.balanceFormatted,
        coinObjectIds: t.coinObjectIds,
      })),
      recentTransfers: prev?.recentTransfers || [],
    }));

    setServerStatus((prev) =>
      prev
        ? {
            ...prev,
            agentSuiBalance: snapshot.sui.balanceSui,
            agentFormattedSui: formattedSuiNum,
            activePolicy: snapshot.activePolicy || prev.activePolicy,
          }
        : prev
    );
  }, []);

  const [liveSystemAlerts, setLiveSystemAlerts] = useState<SystemAlertSocketPayload[]>([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [liveWireWatcherFocus, setLiveWireWatcherFocus] = useState<LiveWireWatcherFocus | null>(null);
  const [treasuryRail, setTreasuryRail] = useState<'sui' | 'solana'>('sui');
  const [notificationInbox, setNotificationInbox] = useState<NotificationInboxItem[]>([]);
  const unreadNotificationCount = notificationInbox.reduce(
    (acc, item) => acc + (item.read ? 0 : 1),
    0
  );

  // Hydrate persistent backend notification feeds (Sui, Solana & Stellar) once signed in
  useEffect(() => {
    if (!authChecked || !authSession || reauthRequired) return;
    let cancelled = false;
    Promise.allSettled([
      fetch(`${getBackendBaseUrl()}/api/sui/guard/alerts/feed`).then((r) => (r.ok ? r.json() : null)),
      fetch(`${getBackendBaseUrl()}/api/solana/alerts/feed`).then((r) => (r.ok ? r.json() : null)),
      fetch(`${getBackendBaseUrl()}/api/stellar/alerts/feed`).then((r) => (r.ok ? r.json() : null)),
    ])
      .then((results) => {
        if (cancelled) return;
        const hydrated: NotificationInboxItem[] = [];
        for (const [idx, res] of results.entries()) {
          if (res.status !== 'fulfilled' || !Array.isArray(res.value?.feed)) continue;
          const feedChain: 'sui' | 'solana' | 'stellar' =
            idx === 0 ? 'sui' : idx === 1 ? 'solana' : 'stellar';
          for (const entry of res.value.feed) {
            if (!entry?.id || !entry?.title) continue;
            hydrated.push({
              id: String(entry.id),
              chain: entry.chain || feedChain,
              source:
                entry.source ||
                (feedChain === 'sui'
                  ? 'sui_manual'
                  : feedChain === 'solana'
                    ? 'solana_manual'
                    : 'stellar_manual'),
              kind:
                entry.kind === 'spike_alert'
                  ? 'spike_alert'
                  : entry.kind === 'treasury_alert'
                    ? 'treasury_alert'
                    : 'daily_brief',
              severity: entry.severity || (entry.kind === 'spike_alert' ? 'high' : 'info'),
              title: String(entry.title),
              summary:
                typeof entry.summary === 'string' && entry.summary.trim()
                  ? entry.summary
                  : String(entry.body || '')
                      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
                      .replace(/\s+/g, ' ')
                      .trim()
                      .slice(0, 180),
              body: String(entry.body || ''),
              createdAt: String(entry.createdAt || new Date().toISOString()),
              symbol: entry.symbol,
              change24hPct: entry.change24hPct,
              passedCount: entry.passedCount,
              rejectedCount: entry.rejectedCount,
              rejectedReasons: Array.isArray(entry.rejectedReasons)
                ? entry.rejectedReasons
                : undefined,
              primaryUrl: entry.primaryUrl || null,
              deliveries: entry.deliveries,
              read: true,
            });
          }
        }
        hydrated.sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        if (hydrated.length === 0) return;
        setNotificationInbox((prev) => {
          const seen = new Set(prev.map((i) => i.id));
          return [...prev, ...hydrated.filter((h) => !seen.has(h.id))].slice(0, 40);
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [authChecked, authSession, reauthRequired]);

  useVaultEventsSocket({
    enabled: Boolean(authChecked && authSession && !reauthRequired),
    identityId: verifiedIdentityId,
    onConnected: ({ isReconnect }) => {
      if (isReconnect) {
        void syncFromLocalDeviceAndMemWal('ws-reconnect');
        void flushPendingChatSync();
      }
    },
    onSnapshot: applyLiveVaultSnapshot,
    onSystemAlert: (alert) => {
      if (!alert?.id) return;
      setLiveSystemAlerts((prev) => [alert, ...prev.filter((a) => a.id !== alert.id)].slice(0, 4));
      setNotificationInbox((prev) => [
        { ...alert, read: false },
        ...prev.filter((a) => a.id !== alert.id),
      ].slice(0, 40));
    },
    onChatUpdated: (payload) => {
      // Ignore our own tab's sync echo (accounting for both composite `${jti}:${tabId}` and raw `tabId`)
      const origin = (payload?.originSessionId || '').trim();
      const myComposite = getActiveCompositeSessionHeader();
      const myTabId = getOrCreateTabSessionId();
      const isOwnEcho =
        Boolean(origin) &&
        (origin === myComposite ||
          origin === sessionStoreSessionId ||
          origin.endsWith(`:${myTabId}`));
      if (isOwnEcho) {
        return;
      }
      void syncFromLocalDeviceAndMemWal(
        payload?.source === 'conversations_sync' ? 'ws-conversations-updated' : 'ws-chat-updated'
      );
    },
    onVaultEvent: (evt) => {
      if (
        evt.kind === 'POLICY_UPDATED' ||
        evt.kind === 'BAG_DEPOSIT' ||
        evt.kind === 'BAG_WITHDRAW'
      ) {
        const noticeId = `vault-${evt.txDigest || Date.now()}-${evt.eventIndex ?? 0}`;
        const noticeTitle =
          evt.kind === 'BAG_DEPOSIT'
            ? `Vault Deposit Received${evt.amountFormatted ? `: ${evt.amountFormatted}` : ''}`
            : evt.kind === 'BAG_WITHDRAW'
              ? `Vault Withdrawal Executed${evt.amountFormatted ? `: ${evt.amountFormatted}` : ''}`
              : 'Vault Spending Limit Updated';
        const noticeSummary = evt.txDigest
          ? `${evt.moveEventName} confirmed on-chain (${evt.txDigest.slice(0, 10)}...).`
          : `${evt.moveEventName} confirmed on-chain.`;
        const newVaultItem: NotificationInboxItem = {
          id: noticeId,
          source: 'system_bg',
          kind: 'system_notice',
          severity: 'info',
          title: noticeTitle,
          summary: noticeSummary,
          body: noticeSummary,
          createdAt: evt.timestamp || new Date().toISOString(),
          primaryUrl: evt.txDigest ? `https://suiscan.xyz/testnet/tx/${evt.txDigest}` : null,
          deliveries: { wsClients: 1 },
          read: false,
        };
        setNotificationInbox((prev) =>
          [newVaultItem, ...prev.filter((n) => n.id !== noticeId)].slice(0, 40)
        );

        fetchAccountHoldings(chainNetworksRef.current.sui)
          .then((res) => {
            if (res?.holdings) setProfileHoldings(res.holdings);
            if (evt.kind === 'POLICY_UPDATED' && Array.isArray(res?.coinPolicies)) {
              setCoinPolicies(res.coinPolicies);
            }
          })
          .catch(() => {});
      }
    },
  });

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
    // Unwrap markdown links and strip bare URLs by domain so CoinGecko/Solana links never say "on Suiscan"
    const clean = text
      .replace(/\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/gi, '$1')
      .replace(/https?:\/\/(?:suiscan\.xyz|suivision\.xyz)\S*/gi, 'on Suiscan')
      .replace(/https?:\/\/explorer\.solana\.com\S*/gi, 'on Solana Explorer')
      .replace(/https?:\/\/(?:www\.)?(?:coingecko\.com|geckoterminal\.com)\S*/gi, 'on CoinGecko')
      .replace(/https?:\/\/\S+/gi, '')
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
    openSettings('vault', true);
  }

  async function handleLaunchFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!effectiveUserAddress) {
      startGoogleOAuthRedirect().catch((err) =>
        alert(err instanceof Error ? err.message : String(err))
      );
      return;
    }

    const launchMsgId = createChatMsgId();
    const originConvId = activeConversationIdRef.current;
    const originRoomKey = localChatRoomKeyRef.current;
    setLaunching(true);
    setActiveDrawer('none');
    setAiState('thinking');
    setVoiceStatus(`Launching $${tokenSymbol} (${tokenName}) right now…`);
    updateMessagesForConversation(originConvId, (prev) => {
      const msgMs = nextMonotonicChatTimestampMs(prev[prev.length - 1]?.createdAtMs);
      return [
        ...prev,
        {
          id: launchMsgId,
          createdAtMs: msgMs,
          role: 'user',
          text: `Launch $${tokenSymbol} (${tokenName})`,
          timestamp: formatTurnClockTime(new Date(msgMs)),
        },
      ];
    });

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
          conversationId: originConvId,
          persistence: 'client-owned',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 || isAuthRequiredErrorText(res.status, data?.error)) {
        updateMessagesForConversation(originConvId, (prev) =>
          prev.filter((m) => m.id !== launchMsgId)
        );
        promptGoogleReauth(
          'Your sign-in session expired before launching this token. Tap Continue with Google to reconnect.',
          `Launch $${tokenSymbol} (${tokenName})`
        );
        setAiState('idle');
      } else if (data.error) {
        updateMessagesForConversation(originConvId, (prev) => [
          ...prev,
          {
            id: createChatMsgId(),
            createdAtMs: Date.now(),
            role: 'agent',
            text: sanitizeAgentDisplayText(String(data.error)),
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
        const nftArtStudio: NftArtStudioPayloadClient | undefined =
          data.nftArtStudio && data.nftArtStudio.kind === 'nft_art_studio'
            ? (data.nftArtStudio as NftArtStudioPayloadClient)
            : undefined;
        const a2uiSurfaces = filterValidA2UISurfaces(data.a2uiSurfaces);

        const firstPendingZkId =
          Array.isArray(data.pendingZkIntents) && data.pendingZkIntents.length > 0
            ? String(data.pendingZkIntents[0]?.intentId || '') || undefined
            : undefined;
        const switchedAwayMidFlight = activeConversationIdRef.current !== originConvId;
        if (!switchedAwayMidFlight && Array.isArray(data.pendingZkIntents) && data.pendingZkIntents.length > 0) {
          enqueuePendingZkIntents(data.pendingZkIntents);
        }
        const launchReplyId = createChatMsgId();
        const launchReplyMsg: ChatMessage = {
          id: launchReplyId,
          createdAtMs: Date.now(),
          role: 'agent',
          text: data.reply,
          timestamp: formatTurnClockTime(),
          steps: data.steps || [],
          receipts: recs,
          ...(nftArtStudio ? { nftArtStudio } : {}),
          ...(a2uiSurfaces.length > 0 ? { a2uiSurfaces } : {}),
          animateReveal: true,
          ...(firstPendingZkId ? { pendingZkIntentId: firstPendingZkId } : {}),
        };
        if (switchedAwayMidFlight) {
          if (originRoomKey) {
            void getLocalChatDagEngine()
              .ingestMessages({
                roomKey: originRoomKey,
                userAddress: verifiedPasskeyOwner || effectiveUserAddress,
                userGmail: effectiveGmail,
                vaultId: effectiveUserAddress,
                sessionId: sessionStoreSessionId,
                source: 'live',
                messages: sanitizeHydratedMessages([launchReplyMsg]),
              })
              .then(() => void flushPendingChatSync([originRoomKey]))
              .catch(() => {});
          }
        } else {
          if (nftArtStudio || a2uiSurfaces.length > 0) {
            setSelectedNftArtwork(null);
            setActiveArtStudioTurnKey(launchReplyId);
          } else if (recs.some((r) => r.type === 'LAUNCH' || r.type === 'NFT')) {
            setSelectedNftArtwork(null);
            setActiveArtStudioTurnKey(null);
          }
          updateMessagesForConversation(originConvId, (prev) => [...prev, launchReplyMsg]);
        }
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
      if (isAuthRequiredErrorText(undefined, msg)) {
        updateMessagesForConversation(originConvId, (prev) =>
          prev.filter((m) => m.id !== launchMsgId)
        );
        promptGoogleReauth(
          'Your sign-in session expired before launching this token. Tap Continue with Google to reconnect.',
          `Launch $${tokenSymbol} (${tokenName})`
        );
      } else {
        updateMessagesForConversation(originConvId, (prev) => [
          ...prev,
          {
            id: createChatMsgId(),
            createdAtMs: Date.now(),
            role: 'agent',
            text: sanitizeAgentDisplayText(msg),
            timestamp: formatTurnClockTime(),
          },
        ]);
      }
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
      const msg = err instanceof Error ? err.message : String(err);
      if (isAuthRequiredErrorText(undefined, msg)) {
        setHistoryError(null);
        setHistoryPanelOpen(false);
        promptGoogleReauth(
          'Your sign-in session expired. Tap Continue with Google to load your transaction history.'
        );
      } else {
        setHistoryError(msg || 'Unable to load history rows');
      }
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

  async function sendVoiceOrChatPrompt(
    text: string,
    opts?: { forceHttpChat?: boolean; skipUserBubble?: boolean }
  ) {
    if (!text.trim()) return;
    if (!authSession) {
      promptGoogleReauth('Sign in with Google to chat with your agent.', text.trim());
      startGoogleOAuthRedirect('login').catch((err) =>
        alert(err instanceof Error ? err.message : String(err))
      );
      return;
    }

    const wakeMatch = normalizeSpokenAgentWakeCall(text);
    const effectiveText = wakeMatch.normalizedText || text.trim();

    if (reauthRequired) {
      promptGoogleReauth(
        'Your sign-in session expired on this device. Tap Continue with Google to run your request automatically.',
        effectiveText
      );
      return;
    }

    const userMsgId = createChatMsgId();
    const originConvId = activeConversationIdRef.current;
    const originRoomKey = localChatRoomKeyRef.current;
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
    if (!opts?.skipUserBubble) {
      updateMessagesForConversation(originConvId, (prev) => {
        const msgMs = nextMonotonicChatTimestampMs(prev[prev.length - 1]?.createdAtMs);
        return [
          ...prev,
          {
            id: userMsgId,
            createdAtMs: msgMs,
            role: 'user',
            text: effectiveText,
            timestamp: formatTurnClockTime(new Date(msgMs)),
          },
        ];
      });
    }

    // Unified Typing <-> Gemini Live Bridge:
    // When Gemini Live is active and the user types a conversational turn (not a structured
    // Studio payload), route it straight through the live WebSocket so text and speech share
    // one real-time session, voice response, and tool state machine.
    const isStructuredStudioPayload =
      /(?:dicebearStyle|customImageUrls|templateKind|deploymentMode)=/i.test(effectiveText);
    if (
      !opts?.forceHttpChat &&
      !isStructuredStudioPayload &&
      isLiveActiveRef.current &&
      sendTextTurnToLiveRef.current?.(effectiveText)
    ) {
      setAiState('thinking');
      setVoiceStatus(
        wakeMatch.called
          ? `✨ Calling ${wakeMatch.callName} (${wakeMatch.pronunciation}) -> iWallet...`
          : "I'm working on your request…"
      );
      return;
    }

    const restoredIdleOrLiveState = () =>
      isLiveActiveRef.current ? (isLiveMutedRef.current ? 'idle' : 'listening') : 'idle';

    setAiState('thinking');
    const chatReqStartedAt = Date.now();
    const chatRunId = `chat-${chatReqStartedAt}`;
    setLiveProgressRun({
      workerLabel: 'iWallet',
      startedAtMs: chatReqStartedAt,
      steps: [
        {
          runId: chatRunId,
          worker: 'wallet-execution-agent',
          workerLabel: 'iWallet',
          stageId: 'chat_exec',
          label: "I'm working on your request right now…",
          status: 'running',
          startedAtMs: chatReqStartedAt,
          elapsedMs: 0,
        },
      ],
    });
    setVoiceStatus(
      wakeMatch.called
        ? `✨ Calling ${wakeMatch.callName} (${wakeMatch.pronunciation}) -> iWallet...`
        : "I'm working on your request…"
    );

    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: effectiveText,
          history: recentHistory,
          pendingConfirmation: activePendingConfirm || undefined,
          selectedNftArtwork: selectedNftArtworkRef.current || undefined,
          policyObjectId: syncedPolicyId || undefined,
          userAddress: effectiveUserAddress || undefined,
          solanaOwnerAddress: solanaVault.ownerAddress || undefined,
          stellarOwnerAddress: stellarVault.ownerAddress || undefined,
          conversationId: originConvId,
          persistence: 'client-owned',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 || isAuthRequiredErrorText(res.status, data?.error)) {
        updateMessagesForConversation(originConvId, (prev) =>
          prev.filter((m) => m.id !== userMsgId)
        );
        promptGoogleReauth(
          'Your sign-in session expired on this device. Tap Continue with Google to run your request automatically.',
          effectiveText
        );
        setAiState(restoredIdleOrLiveState());
      } else if (data.error) {
        updateMessagesForConversation(originConvId, (prev) => {
          const errMs = nextMonotonicChatTimestampMs(prev[prev.length - 1]?.createdAtMs);
          return [
            ...prev,
            {
              id: createChatMsgId(),
              createdAtMs: errMs,
              role: 'agent',
              text: sanitizeAgentDisplayText(String(data.error)),
              timestamp: formatTurnClockTime(new Date(errMs)),
              animateReveal: true,
            },
          ];
        });
        setAiState(restoredIdleOrLiveState());
      } else {
        if (data.policyId) setSyncedPolicyId(data.policyId);
        const recs: ExecutionReceipt[] = Array.isArray(data.receipts)
          ? data.receipts.filter(
              (r: ExecutionReceipt) =>
                (Array.isArray(r?.transactions) &&
                  r.transactions.some((tx) => Boolean(tx?.suiscanUrl || tx?.digest))) ||
                (Array.isArray(r?.objects) &&
                  r.objects.some((obj) =>
                    Boolean(
                      obj?.suiscanUrl &&
                        (String(obj.suiscanUrl).includes('solana.com') ||
                          (Boolean(getStellarExplorerBaseUrlClient('testnet')) &&
                            String(obj.suiscanUrl).startsWith(
                              getStellarExplorerBaseUrlClient('testnet')
                            )) ||
                          (Boolean(getStellarExplorerBaseUrlClient('mainnet')) &&
                            String(obj.suiscanUrl).startsWith(
                              getStellarExplorerBaseUrlClient('mainnet')
                            )))
                    )
                  ))
            )
          : [];
        const charts: ChatChartSpecClient[] = Array.isArray(data.charts)
          ? data.charts.filter((c: unknown): c is ChatChartSpecClient => isValidChatChartSpec(c))
          : [];

        const nftArtStudio: NftArtStudioPayloadClient | undefined =
          data.nftArtStudio && data.nftArtStudio.kind === 'nft_art_studio'
            ? (data.nftArtStudio as NftArtStudioPayloadClient)
            : undefined;
        const a2uiSurfaces = filterValidA2UISurfaces(data.a2uiSurfaces);

        const switchedAwayMidFlight = activeConversationIdRef.current !== originConvId;
        const firstPendingZkId =
          Array.isArray(data.pendingZkIntents) && data.pendingZkIntents.length > 0
            ? String(data.pendingZkIntents[0]?.intentId || '') || undefined
            : undefined;
        if (!switchedAwayMidFlight) {
          if (Array.isArray(data.pendingZkIntents) && data.pendingZkIntents.length > 0) {
            enqueuePendingZkIntents(data.pendingZkIntents);
            setPendingConfirmation(null);
            setPendingOwnerSend(null);
            setPendingTrustedRecipient(null);
            setPendingSolanaPtbPolicy(null);
          } else if (data.pendingStellarZkIntent) {
            setPendingStellarZkIntent(data.pendingStellarZkIntent);
            setStellarZkIntentError(null);
            setPendingSolanaPtbPolicy(null);
            setPendingTrustedRecipient(null);
            setPendingOwnerSend(null);
            setPendingConfirmation(null);
          } else if (data.pendingSolanaPtbPolicy) {
            setPendingSolanaPtbPolicy(data.pendingSolanaPtbPolicy);
            setSolanaPtbPolicyError(null);
            setPendingStellarZkIntent(null);
            setPendingTrustedRecipient(null);
            setPendingOwnerSend(null);
            setPendingConfirmation(null);
          } else if (data.pendingTrustedRecipient) {
            setPendingTrustedRecipient(data.pendingTrustedRecipient);
            setTrustedRecipientError(null);
            setPendingSolanaPtbPolicy(null);
            setPendingOwnerSend(null);
            setPendingConfirmation(null);
          } else if (data.pendingOwnerSend) {
            setPendingOwnerSend(data.pendingOwnerSend);
            setOwnerSendError(null);
            setPendingSolanaPtbPolicy(null);
            setPendingTrustedRecipient(null);
            setPendingConfirmation(null);
          } else if (
            data.pendingConfirmation &&
            (data.pendingConfirmation.domain || data.pendingConfirmation.targetAddress)
          ) {
            setPendingConfirmation(data.pendingConfirmation);
            setPendingOwnerSend(null);
            setPendingTrustedRecipient(null);
            setPendingSolanaPtbPolicy(null);
          } else {
            setPendingConfirmation(null);
            setPendingSolanaPtbPolicy(null);
            setPendingOwnerSend(null);
            setPendingTrustedRecipient(null);
          }
        }
        const chatAgentMsgId = createChatMsgId();
        const replyMs = nextMonotonicChatTimestampMs(
          switchedAwayMidFlight ? undefined : messagesRef.current[messagesRef.current.length - 1]?.createdAtMs
        );
        const agentReplyMsg: ChatMessage = {
          id: chatAgentMsgId,
          createdAtMs: replyMs,
          role: 'agent',
          text: sanitizeAgentDisplayText(String(data.reply || '')),
          timestamp: formatTurnClockTime(new Date(replyMs)),
          steps: data.steps || [],
          receipts: recs.length > 0 ? recs : undefined,
          charts: charts.length > 0 ? charts : undefined,
          ...(nftArtStudio ? { nftArtStudio } : {}),
          ...(a2uiSurfaces.length > 0 ? { a2uiSurfaces } : {}),
          animateReveal: true,
          ...(firstPendingZkId ? { pendingZkIntentId: firstPendingZkId } : {}),
        };
        if (switchedAwayMidFlight) {
          // Persist the completed reply silently into the originating conversation's DAG room
          if (originRoomKey) {
            void getLocalChatDagEngine()
              .ingestMessages({
                roomKey: originRoomKey,
                userAddress: verifiedPasskeyOwner || effectiveUserAddress,
                userGmail: effectiveGmail,
                vaultId: effectiveUserAddress,
                sessionId: sessionStoreSessionId,
                source: 'live',
                messages: sanitizeHydratedMessages([agentReplyMsg]),
              })
              .then(() => {
                void flushPendingChatSync([originRoomKey]);
              })
              .catch(() => {});
          }
          setConversations((prev) =>
            prev.map((c) =>
              c.id === originConvId
                ? {
                    ...c,
                    lastMessagePreview: buildMessagePreview(agentReplyMsg.text),
                    messageCount: c.messageCount + 1,
                    updatedAtMs: Math.max(c.updatedAtMs, Date.now()),
                  }
                : c
            )
          );
        } else {
          if (nftArtStudio || a2uiSurfaces.length > 0) {
            setSelectedNftArtwork(null);
            setActiveArtStudioTurnKey(chatAgentMsgId);
          } else if (recs.some((r) => r.type === 'LAUNCH' || r.type === 'NFT')) {
            setSelectedNftArtwork(null);
            setActiveArtStudioTurnKey(null);
          }
          updateMessagesForConversation(originConvId, (prev) => [...prev, agentReplyMsg]);
          if (typeof data.reply === 'string' && data.reply.trim()) {
            syncTextTurnToLiveRef.current?.(effectiveText, data.reply);
          }
        }
        fetchMarketFeed();
        fetchAgentPortfolio();
        if (data.updatedVoicePersona) {
          setVoicePersona({
            gender: data.updatedVoicePersona.gender === 'masculine' ? 'masculine' : 'feminine',
            voiceName:
              data.updatedVoicePersona.voiceName ||
              (data.updatedVoicePersona.gender === 'masculine' ? 'Charon' : 'Aoede'),
            diction:
              data.updatedVoicePersona.dictionStyle ||
              data.updatedVoicePersona.diction ||
              'conversational',
            accentLocale: data.updatedVoicePersona.accentLocale || 'en-US',
            customPersona: String(data.updatedVoicePersona.customPersona || ''),
          });
          void reconnectPersonaRef.current?.(
            "[Confirm warmly in one short sentence that you have switched to the user's requested voice timbre and diction!]"
          );
        } else {
          setAiState(restoredIdleOrLiveState());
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
      if (isAuthRequiredErrorText(undefined, msg)) {
        updateMessagesForConversation(originConvId, (prev) =>
          prev.filter((m) => m.id !== userMsgId)
        );
        promptGoogleReauth(
          'Your sign-in session expired on this device. Tap Continue with Google to run your request automatically.',
          effectiveText
        );
      } else {
        updateMessagesForConversation(originConvId, (prev) => [
          ...prev,
          {
            id: createChatMsgId(),
            createdAtMs: Date.now(),
            role: 'agent',
            text: sanitizeAgentDisplayText(msg),
            timestamp: formatTurnClockTime(),
          },
        ]);
      }
      setAiState(restoredIdleOrLiveState());
    } finally {
      setLiveProgressRun((prev) =>
        prev?.steps?.some((s) => s.runId === chatRunId) ? null : prev
      );
      setVoiceStatus(
        isLiveActiveRef.current
          ? 'Gemini Live Active — speak naturally anytime (click Orb to turn mic off)'
          : 'Tap the mic button below to speak'
      );
    }
  }

  async function handleSaveOnboardingPreferences(patch: {
    termsAcceptedAt?: string;
    termsVersion?: string;
    marketUpdateEmailsOptIn?: boolean;
    cashOnrampWaitlist?: boolean;
    onboardingCompleted?: boolean;
  }) {
    if (typeof patch.marketUpdateEmailsOptIn === 'boolean') {
      setMarketUpdateEmailsOptIn(patch.marketUpdateEmailsOptIn);
    }
    if (typeof patch.cashOnrampWaitlist === 'boolean') {
      setCashOnrampWaitlist(patch.cashOnrampWaitlist);
    }
    if (patch.onboardingCompleted || patch.termsAcceptedAt) {
      if (patch.onboardingCompleted) {
        setOnboardingCompleted(true);
      }
      if (typeof window !== 'undefined' && workspaceUserKey && patch.onboardingCompleted) {
        try {
          window.localStorage.setItem(`iwallet:onboarding:v1:${workspaceUserKey}`, '1');
        } catch {
          // ignore
        }
      }
    }
    if (authSession) {
      try {
        await backendFetch(`${getBackendBaseUrl()}/api/user-records`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            preferences: patch,
          }),
        });
      } catch {
        // Non-fatal — local storage persists completion
      }
    }
  }

  async function handleToggleMarketPref(
    key: 'marketTickerEnabled' | 'marketAlertsEnabled',
    nextValue: boolean
  ) {
    marketPrefsDbHydratedRef.current = true;
    if (key === 'marketTickerEnabled') {
      setMarketTickerEnabled(nextValue);
    } else {
      setMarketAlertsEnabled(nextValue);
      if (!nextValue) {
        setLiveSystemAlerts([]);
      }
    }
    if (workspaceUserKey) {
      saveSettingsWorkspace(workspaceUserKey, { [key]: nextValue });
    }
    if (authSession) {
      const railMigratedKey = workspaceUserKey
        ? `iwallet:live_wire_rail_v1:${workspaceUserKey}`
        : 'iwallet:live_wire_rail_v1';
      if (key === 'marketTickerEnabled' && typeof window !== 'undefined') {
        window.localStorage.setItem(railMigratedKey, '1');
      }
      try {
        await backendFetch(`${getBackendBaseUrl()}/api/user-records`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            preferences: {
              [key]: nextValue,
              ...(key === 'marketTickerEnabled' ? { liveWireRailRestoredV1: true } : {}),
            },
          }),
        });
      } catch {
        // Local storage already persisted; next sync will reconcile
      }
    }
  }

  async function handleA2UIAction(
    envelope: A2UIActionEnvelopeClient
  ): Promise<A2UIActionDispatchResult> {
    if (
      envelope.actionName === 'market.ask_ai' ||
      envelope.actionName === 'prediction.place_bet' ||
      envelope.actionName === 'perps.open_position'
    ) {
      const prompt = String(envelope.context?.prompt || '').trim();
      if (prompt) {
        navigateView('chat');
        void sendVoiceOrChatPrompt(prompt);
        return { ok: true };
      }
    }
    const originConvId = activeConversationIdRef.current;
    const originRoomKey = localChatRoomKeyRef.current;
    const restoredIdleOrLiveState = () =>
      isLiveActiveRef.current ? (isLiveMutedRef.current ? 'idle' : 'listening') : 'idle';
    const startedAt = Date.now();
    const isStudioSelectionAction =
      envelope.actionName === 'nft.select_collection' ||
      envelope.actionName === 'nft.open_launch_studio';
    const actionLabel =
      envelope.actionName === 'nft.mint'
        ? 'Minting your NFT on Sui…'
        : envelope.actionName === 'nft.launch_collection'
          ? 'Launching your Move 2024 NFT collection on Sui…'
          : envelope.actionName === 'nft.update_collection'
            ? 'Updating your NFT collection on Sui…'
            : envelope.actionName === 'nft.select_collection'
              ? 'Loading collection…'
              : envelope.actionName === 'nft.open_launch_studio'
                ? 'Opening launch studio…'
                : 'Submitting your action on Sui…';

    setAiState('thinking');
    setLiveProgressRun({
      workerLabel: 'iWallet',
      startedAtMs: startedAt,
      steps: [
        {
          runId: `a2ui-${startedAt}`,
          worker: 'wallet-execution-agent',
          workerLabel: 'iWallet',
          stageId: 'a2ui_exec',
          label: actionLabel,
          status: 'running',
          startedAtMs: startedAt,
          elapsedMs: 0,
        },
      ],
    });
    setVoiceStatus(actionLabel);

    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/a2ui/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          renderer_to_agent: envelope,
          conversationId: originConvId,
          persistence: 'client-owned',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 || isAuthRequiredErrorText(res.status, data?.error)) {
        promptGoogleReauth(
          'Your sign-in session expired on this device. Tap Continue with Google to sign back in and retry.'
        );
        return { ok: false, error: 'Please sign in again to submit this action.' };
      }
      if (!res.ok || data?.error) {
        return {
          ok: false,
          error: String(data?.error || `Action failed (HTTP ${res.status})`),
        };
      }

      if (data.policyId) setSyncedPolicyId(data.policyId);
      const recs: ExecutionReceipt[] = Array.isArray(data.receipts)
        ? data.receipts.filter(
            (r: ExecutionReceipt) =>
              (Array.isArray(r?.transactions) &&
                r.transactions.some((tx) => Boolean(tx?.suiscanUrl || tx?.digest))) ||
              (Array.isArray(r?.objects) &&
                r.objects.some((obj) =>
                  Boolean(obj?.suiscanUrl && String(obj.suiscanUrl).includes('solana.com'))
                ))
          )
        : [];
      const nextSurfaces = filterValidA2UISurfaces(data.a2uiSurfaces);
      const firstPendingZkId =
        Array.isArray(data.pendingZkIntents) && data.pendingZkIntents.length > 0
          ? String(data.pendingZkIntents[0]?.intentId || '') || undefined
          : undefined;
      const switchedAwayMidFlight = activeConversationIdRef.current !== originConvId;
      if (!switchedAwayMidFlight && Array.isArray(data.pendingZkIntents) && data.pendingZkIntents.length > 0) {
        enqueuePendingZkIntents(data.pendingZkIntents);
      }

      const msgId = createChatMsgId();
      const cleanA2uiReply = sanitizeAgentDisplayText(
        String(data.reply || 'Done — confirmed on Sui.')
      );
      if (switchedAwayMidFlight) {
        if (originRoomKey) {
          const msgMs = Date.now();
          const a2uiReplyMsg: ChatMessage = {
            id: msgId,
            createdAtMs: msgMs,
            role: 'agent',
            text: cleanA2uiReply,
            timestamp: formatTurnClockTime(new Date(msgMs)),
            steps: data.steps || [],
            receipts: recs.length > 0 ? recs : undefined,
            ...(nextSurfaces.length > 0 ? { a2uiSurfaces: nextSurfaces } : {}),
            animateReveal: false,
            ...(firstPendingZkId ? { pendingZkIntentId: firstPendingZkId } : {}),
          };
          void getLocalChatDagEngine()
            .ingestMessages({
              roomKey: originRoomKey,
              userAddress: verifiedPasskeyOwner || effectiveUserAddress,
              userGmail: effectiveGmail,
              vaultId: effectiveUserAddress,
              sessionId: sessionStoreSessionId,
              source: 'live',
              messages: sanitizeHydratedMessages([a2uiReplyMsg]),
            })
            .then(() => void flushPendingChatSync([originRoomKey]))
            .catch(() => {});
          setConversations((prev) =>
            prev.map((c) =>
              c.id === originConvId
                ? {
                    ...c,
                    lastMessagePreview: buildMessagePreview(a2uiReplyMsg.text),
                    messageCount: c.messageCount + 1,
                    updatedAtMs: Math.max(c.updatedAtMs, Date.now()),
                  }
                : c
            )
          );
        }
      } else {
        if (nextSurfaces.length > 0) {
          setSelectedNftArtwork(null);
          setActiveArtStudioTurnKey(msgId);
        } else if (recs.length > 0 || firstPendingZkId) {
          setSelectedNftArtwork(null);
          setActiveArtStudioTurnKey(null);
        }
        updateMessagesForConversation(originConvId, (prev) => {
          const msgMs = nextMonotonicChatTimestampMs(prev[prev.length - 1]?.createdAtMs);
          return [
            ...prev,
            {
              id: msgId,
              createdAtMs: msgMs,
              role: 'agent',
              text: cleanA2uiReply,
              timestamp: formatTurnClockTime(new Date(msgMs)),
              steps: data.steps || [],
              receipts: recs.length > 0 ? recs : undefined,
              ...(nextSurfaces.length > 0 ? { a2uiSurfaces: nextSurfaces } : {}),
              animateReveal: true,
              ...(firstPendingZkId ? { pendingZkIntentId: firstPendingZkId } : {}),
            },
          ];
        });
      }
      if (cleanA2uiReply.trim()) {
        const a2uiSummaryLabel =
          envelope.actionName === 'nft.select_collection'
            ? `Selected collection ${String(envelope.context?.collectionName || envelope.context?.collectionRef || '')}`.trim()
            : envelope.actionName === 'nft.open_launch_studio'
              ? 'Opened new NFT collection launch studio'
              : envelope.actionName === 'nft.mint'
                ? 'Submitted NFT mint on Sui'
                : envelope.actionName === 'nft.launch_collection'
                  ? 'Submitted NFT collection launch on Sui'
                  : `Submitted ${envelope.actionName}`;
        syncTextTurnToLiveRef.current?.(a2uiSummaryLabel, cleanA2uiReply);
      }

      if (!isStudioSelectionAction) {
        fetchMarketFeed();
        fetchAgentPortfolio();
      }
      return {
        ok: true,
        ...(isStudioSelectionAction
          ? {}
          : {
              message: firstPendingZkId
                ? 'Prepared — authorize your device proof below to finalize on Sui.'
                : 'Submitted on Sui — check your receipt below.',
            }),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: sanitizeAgentDisplayText(msg) };
    } finally {
      setAiState(restoredIdleOrLiveState());
      setLiveProgressRun(null);
      setVoiceStatus(
        isLiveActiveRef.current
          ? 'Gemini Live Active — speak naturally anytime (click Orb to turn mic off)'
          : 'Tap the mic button below to speak'
      );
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
    const originConvId = activeConversationIdRef.current;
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
      updateMessagesForConversation(originConvId, (prev) => [
        ...prev,
        {
          id: createChatMsgId(),
          createdAtMs: Date.now(),
          role: 'agent',
          text: infoMsg,
          timestamp: formatTurnClockTime(),
        },
      ]);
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
      !isSettingsView &&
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

  // Coalesce high-frequency interim Gemini Live transcript chunks (~80ms) to prevent mobile root re-render storms
  const pendingInputTranscriptRef = useRef<string | null>(null);
  const inputTranscriptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingOutputTranscriptRef = useRef<string | null>(null);
  const outputTranscriptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (inputTranscriptTimerRef.current) clearTimeout(inputTranscriptTimerRef.current);
      if (outputTranscriptTimerRef.current) clearTimeout(outputTranscriptTimerRef.current);
    };
  }, []);

  const {
    liveAvailable,
    isSessionReady,
    isLiveActive,
    isStartingMic,
    isStandbyWake,
    isConnecting: isLiveConnecting,
    isRecovering: isLiveRecovering,
    needsTapToResume,
    isMuted: isLiveMuted,
    activeTasks: activeLiveTasks,
    interactionLevelRef,
    liveError,
    startLiveSession,
    stopLiveSession,
    endLiveSession,
    resumeAfterInterruption,
    interruptPlayback,
    reconnectWithUpdatedPersona,
    toggleMute: toggleLiveMute,
    cancelLiveTurn,
    cancelTask: cancelLiveTask,
    sendTextTurnToLive,
    syncTextTurnToLive,
    markConversationContextDirty,
  } = useGeminiLiveVoice({
    volumePct: lumaVolume,
    ttsEnabled,
    echoProtectionEnabled,
    bargeInEnabled,
    agentName: authSession?.agentCallName || wakeSubdomainLabel || 'iWallet AI',
    handsFreeEnabled: handsFreeReady,
    idleTimeoutMs: 120_000,
    wakeIdentity: wakeIdentityMemo,
    activeHistoryContext: activeHistoryContextForLive,
    pendingConfirmation,
    selectedNftArtwork,
    recentChatTurns: messages
      .filter((m) => typeof m.text === 'string' && m.text.trim().length > 0)
      .slice(-12)
      .map((m) => ({
        role: m.role === 'user' ? ('user' as const) : ('assistant' as const),
        content: m.text.trim().slice(0, 400),
      })),
    onAiStateChange: (nextState) => {
      setAiState(nextState);
    },
    onStatusText: setVoiceStatus,
    onAgentProgress: (event) => {
      setLiveProgressRun((prev) => reduceLiveWorkerProgressRun(prev, event));
    },
    onAgentProgressClear: () => {
      setLiveProgressRun(null);
    },
    onFlushPendingTranscript: () => {
      if (inputTranscriptTimerRef.current) {
        clearTimeout(inputTranscriptTimerRef.current);
        inputTranscriptTimerRef.current = null;
      }
      const pending = (pendingInputTranscriptRef.current ?? liveTranscriptRef.current ?? '').trim();
      pendingInputTranscriptRef.current = null;
      if (!pending) return;
      setLiveTranscript('');
      updateMessagesForConversation(activeConversationIdRef.current, (prev) => {
        const msgMs = nextMonotonicChatTimestampMs(prev[prev.length - 1]?.createdAtMs);
        return applyFinalInputTranscript(prev, pending, msgMs, {
          ts: formatTurnClockTime(new Date(msgMs)),
          makeId: createChatMsgId,
        });
      });
    },
    onTurnCancelled: () => {
      setLiveProgressRun(null);
      setPendingConfirmation(null);
      setPendingOwnerSend(null);
      setVoiceStatus('Cancelled');
    },
    onInputTranscript: (txt, isFinal) => {
      if (isFinal && txt.trim()) {
        if (inputTranscriptTimerRef.current) {
          clearTimeout(inputTranscriptTimerRef.current);
          inputTranscriptTimerRef.current = null;
        }
        pendingInputTranscriptRef.current = null;
        setLiveTranscript('');
        updateMessagesForConversation(activeConversationIdRef.current, (prev) => {
          const msgMs = nextMonotonicChatTimestampMs(prev[prev.length - 1]?.createdAtMs);
          return applyFinalInputTranscript(prev, txt, msgMs, {
            ts: formatTurnClockTime(new Date(msgMs)),
            makeId: createChatMsgId,
          });
        });
      } else if (!txt) {
        if (inputTranscriptTimerRef.current) {
          clearTimeout(inputTranscriptTimerRef.current);
          inputTranscriptTimerRef.current = null;
        }
        pendingInputTranscriptRef.current = null;
        setLiveTranscript('');
      } else {
        pendingInputTranscriptRef.current = txt;
        if (!inputTranscriptTimerRef.current) {
          inputTranscriptTimerRef.current = setTimeout(() => {
            inputTranscriptTimerRef.current = null;
            if (pendingInputTranscriptRef.current !== null) {
              setLiveTranscript(pendingInputTranscriptRef.current);
              pendingInputTranscriptRef.current = null;
            }
          }, 80);
        }
      }
    },
    onOutputTranscript: (txt, isFinal, meta) => {
      if (isFinal && txt.trim()) {
        if (outputTranscriptTimerRef.current) {
          clearTimeout(outputTranscriptTimerRef.current);
          outputTranscriptTimerRef.current = null;
        }
        pendingOutputTranscriptRef.current = null;
        const finalAgentText = txt.trim();
        // Interim pre-tool narrations ("I am performing the live price check...") belong in the
        // transient live status pill, NOT as a persisted chat bubble that duplicates turn_artifacts.
        if (meta?.workerPending) {
          setVoiceStatus(finalAgentText);
          setLiveOutputText('');
          return;
        }
        updateMessagesForConversation(activeConversationIdRef.current, (prev) => {
          const msgMs = nextMonotonicChatTimestampMs(prev[prev.length - 1]?.createdAtMs);
          return applyFinalOutputTranscript(prev, finalAgentText, msgMs, {
            ts: formatTurnClockTime(new Date(msgMs)),
            makeId: createChatMsgId,
            workerPending: false,
          });
        });
        setLiveOutputText('');
      } else if (!txt) {
        if (outputTranscriptTimerRef.current) {
          clearTimeout(outputTranscriptTimerRef.current);
          outputTranscriptTimerRef.current = null;
        }
        pendingOutputTranscriptRef.current = null;
        setLiveOutputText('');
      } else if (meta?.workerPending) {
        setVoiceStatus(txt);
      } else {
        pendingOutputTranscriptRef.current = txt;
        if (!outputTranscriptTimerRef.current) {
          outputTranscriptTimerRef.current = setTimeout(() => {
            outputTranscriptTimerRef.current = null;
            if (pendingOutputTranscriptRef.current !== null) {
              setLiveOutputText(pendingOutputTranscriptRef.current);
              pendingOutputTranscriptRef.current = null;
            }
          }, 80);
        }
      }
    },
    onTurnArtifacts: (payload) => {
      const incomingArtifactId =
        typeof payload.artifactId === 'string' && payload.artifactId.trim()
          ? payload.artifactId.trim()
          : '';
      if (incomingArtifactId) {
        if (seenLiveArtifactIdsRef.current.has(incomingArtifactId)) {
          return;
        }
        seenLiveArtifactIdsRef.current.add(incomingArtifactId);
        if (seenLiveArtifactIdsRef.current.size > 100) {
          const oldest = seenLiveArtifactIdsRef.current.values().next().value;
          if (oldest) seenLiveArtifactIdsRef.current.delete(oldest);
        }
      }

      if (outputTranscriptTimerRef.current) {
        clearTimeout(outputTranscriptTimerRef.current);
        outputTranscriptTimerRef.current = null;
      }
      pendingOutputTranscriptRef.current = null;
      setLiveOutputText('');

      if (payload.policyId) setSyncedPolicyId(payload.policyId);
      const recs: ExecutionReceipt[] = Array.isArray(payload.receipts)
        ? payload.receipts.filter(
            (r: ExecutionReceipt) =>
              (Array.isArray(r?.transactions) &&
                r.transactions.some((tx) => Boolean(tx?.suiscanUrl || tx?.digest))) ||
              (Array.isArray(r?.objects) &&
                r.objects.some((obj) =>
                  Boolean(obj?.suiscanUrl && String(obj.suiscanUrl).includes('solana.com'))
                ))
          )
        : [];
      const charts: ChatChartSpecClient[] = Array.isArray(payload.charts)
        ? payload.charts.filter((c: unknown): c is ChatChartSpecClient => isValidChatChartSpec(c))
        : [];

      const nftArtStudio: NftArtStudioPayloadClient | undefined =
        payload.nftArtStudio && payload.nftArtStudio.kind === 'nft_art_studio'
          ? (payload.nftArtStudio as NftArtStudioPayloadClient)
          : undefined;
      const a2uiSurfaces = filterValidA2UISurfaces(payload.a2uiSurfaces);

      const liveFallbackMsgId = createChatMsgId();
      if (nftArtStudio || a2uiSurfaces.length > 0) {
        setSelectedNftArtwork(null);
        setActiveArtStudioTurnKey(incomingArtifactId ? `${incomingArtifactId}:a` : liveFallbackMsgId);
      } else if (recs.some((r) => r.type === 'LAUNCH' || r.type === 'NFT')) {
        setSelectedNftArtwork(null);
        setActiveArtStudioTurnKey(null);
      }

      const firstPendingZkId =
        Array.isArray(payload.pendingZkIntents) && payload.pendingZkIntents.length > 0
          ? String(payload.pendingZkIntents[0]?.intentId || '') || undefined
          : undefined;
      if (Array.isArray(payload.pendingZkIntents) && payload.pendingZkIntents.length > 0) {
        enqueuePendingZkIntents(payload.pendingZkIntents);
        setPendingConfirmation(null);
        setPendingOwnerSend(null);
        setPendingTrustedRecipient(null);
        setPendingSolanaPtbPolicy(null);
      } else if (payload.pendingStellarZkIntent) {
        setPendingStellarZkIntent(payload.pendingStellarZkIntent);
        setStellarZkIntentError(null);
        setPendingSolanaPtbPolicy(null);
        setPendingTrustedRecipient(null);
        setPendingOwnerSend(null);
        setPendingConfirmation(null);
      } else if (payload.pendingSolanaPtbPolicy) {
        setPendingSolanaPtbPolicy(payload.pendingSolanaPtbPolicy);
        setSolanaPtbPolicyError(null);
        setPendingStellarZkIntent(null);
        setPendingTrustedRecipient(null);
        setPendingOwnerSend(null);
        setPendingConfirmation(null);
      } else if (payload.pendingTrustedRecipient) {
        setPendingTrustedRecipient(payload.pendingTrustedRecipient);
        setTrustedRecipientError(null);
        setPendingSolanaPtbPolicy(null);
        setPendingOwnerSend(null);
        setPendingConfirmation(null);
      } else if (payload.pendingOwnerSend) {
        setPendingOwnerSend(payload.pendingOwnerSend);
        setOwnerSendError(null);
        setPendingSolanaPtbPolicy(null);
        setPendingTrustedRecipient(null);
        setPendingConfirmation(null);
      } else if (
        payload.pendingConfirmation &&
        (payload.pendingConfirmation.domain || payload.pendingConfirmation.targetAddress)
      ) {
        setPendingConfirmation(payload.pendingConfirmation);
        setPendingOwnerSend(null);
        setPendingTrustedRecipient(null);
        setPendingSolanaPtbPolicy(null);
      } else {
        setPendingConfirmation(null);
        setPendingOwnerSend(null);
        setPendingTrustedRecipient(null);
        setPendingSolanaPtbPolicy(null);
      }

      const fallbackPendingTranscript = (
        pendingInputTranscriptRef.current ??
        liveTranscriptRef.current ??
        ''
      ).trim();
      const effectiveUserText = (payload.userText || fallbackPendingTranscript).trim();
      if (fallbackPendingTranscript) {
        if (inputTranscriptTimerRef.current) {
          clearTimeout(inputTranscriptTimerRef.current);
          inputTranscriptTimerRef.current = null;
        }
        pendingInputTranscriptRef.current = null;
        setLiveTranscript('');
      }

      const sanitizedReply = sanitizeAgentDisplayText(String(payload.reply || ''));
      const hasPendingOverlay = Boolean(
        payload.pendingConfirmation ||
          payload.pendingOwnerSend ||
          payload.pendingTrustedRecipient ||
          payload.pendingSolanaPtbPolicy ||
          payload.pendingStellarZkIntent
      );

      if (
        recs.length > 0 ||
        charts.length > 0 ||
        Boolean(nftArtStudio) ||
        a2uiSurfaces.length > 0 ||
        Boolean(firstPendingZkId) ||
        hasPendingOverlay ||
        (payload.steps && payload.steps.length > 0) ||
        Boolean(sanitizedReply)
      ) {
        updateMessagesForConversation(activeConversationIdRef.current, (prev) => {
          const nowMs = nextMonotonicChatTimestampMs(prev[prev.length - 1]?.createdAtMs);
          const ts = formatTurnClockTime(new Date(nowMs));
          // Deterministic turn identity: exactly one agent bubble (`${artifactId}:a`) + one user bubble
          // (`${artifactId}:u`) per worker turn, regardless of event ordering, resume replays or refresh.
          if (incomingArtifactId) {
            return applyTurnArtifacts(
              prev,
              {
                artifactId: incomingArtifactId,
                userText: effectiveUserText,
                reply: sanitizedReply,
                steps: payload.steps,
                receipts: recs,
                charts,
                nftArtStudio,
                ...(a2uiSurfaces.length > 0 ? { a2uiSurfaces } : {}),
                workerTrace: payload.workerTrace,
                pendingZkIntentId: firstPendingZkId,
                hasPendingAction: hasPendingOverlay,
              },
              nowMs,
              { ts, makeId: createChatMsgId }
            ) as ChatMessage[];
          }
          const lastIdx = prev.length - 1;
          const last = prev[lastIdx];
          // Upgrade an immediate pre-tool acknowledgement bubble in place when this turn carries pending ZK proving
          if (
            firstPendingZkId &&
            last &&
            last.role === 'agent' &&
            !last.receipts?.length &&
            !last.pendingZkIntentId
          ) {
            const updated = [...prev];
            updated[lastIdx] = {
              ...last,
              createdAtMs: last.createdAtMs ?? nowMs,
              text: sanitizedReply || last.text,
              timestamp: last.timestamp || ts,
              steps: payload.steps || last.steps || [],
              receipts: recs.length > 0 ? recs : last.receipts,
              charts: charts.length > 0 ? charts : last.charts,
              ...(nftArtStudio ? { nftArtStudio } : last.nftArtStudio ? { nftArtStudio: last.nftArtStudio } : {}),
              ...(a2uiSurfaces.length > 0
                ? { a2uiSurfaces }
                : last.a2uiSurfaces?.length
                  ? { a2uiSurfaces: last.a2uiSurfaces }
                  : {}),
              ...(payload.workerTrace ? { workerTrace: payload.workerTrace } : {}),
              pendingZkIntentId: firstPendingZkId,
              animateReveal: false,
              fromLiveTool: true,
            };
            return updated;
          }

          // Defense-in-depth coalescing: if a consecutive live-tool agent bubble for the same
          // read-only tool family (e.g. balance query) or identical reply arrives within 20s with
          // no intervening user turn and no distinct new tx digests, update in place instead of duplicating.
          if (last && last.role === 'agent' && last.fromLiveTool) {
            const ageMs =
              typeof last.createdAtMs === 'number' ? Math.max(0, nowMs - last.createdAtMs) : Infinity;
            const lastTools = new Set((last.steps || []).map((s: any) => String(s?.tool || '')));
            const nextTools = new Set((payload.steps || []).map((s: any) => String(s?.tool || '')));
            const isSameBalanceTool =
              (lastTools.has('get_agent_wallet_assets') || lastTools.has('get_wallet_balance')) &&
              (nextTools.has('get_agent_wallet_assets') || nextTools.has('get_wallet_balance'));
            const lastDigests = new Set(
              (last.receipts || []).flatMap((r) =>
                (r.transactions || []).map((tx) => String(tx.digest || '').trim()).filter(Boolean)
              )
            );
            const hasDistinctNewDigest = recs.some((r) =>
              (r.transactions || []).some((tx) => {
                const d = String(tx.digest || '').trim();
                return Boolean(d && !lastDigests.has(d));
              })
            );
            const normLast = String(last.text || '').trim().toLowerCase();
            const normNext = sanitizedReply.trim().toLowerCase();
            if (
              ageMs <= 20_000 &&
              !hasDistinctNewDigest &&
              (isSameBalanceTool || (normLast && normLast === normNext))
            ) {
              const updated = [...prev];
              updated[lastIdx] = {
                ...last,
                createdAtMs: last.createdAtMs ?? nowMs,
                text: sanitizedReply || last.text,
                timestamp: last.timestamp || ts,
                steps: payload.steps?.length ? payload.steps : last.steps || [],
                receipts: recs.length > 0 ? recs : last.receipts,
                charts: charts.length > 0 ? charts : last.charts,
                ...(nftArtStudio ? { nftArtStudio } : last.nftArtStudio ? { nftArtStudio: last.nftArtStudio } : {}),
                ...(a2uiSurfaces.length > 0
                  ? { a2uiSurfaces }
                  : last.a2uiSurfaces?.length
                    ? { a2uiSurfaces: last.a2uiSurfaces }
                    : {}),
                ...(payload.workerTrace ? { workerTrace: payload.workerTrace } : {}),
                animateReveal: false,
                fromLiveTool: true,
              };
              return updated;
            }
          }

          return [
            ...prev,
            {
              id: liveFallbackMsgId,
              createdAtMs: nowMs,
              role: 'agent',
              text: sanitizedReply,
              timestamp: ts,
              steps: payload.steps || [],
              receipts: recs.length > 0 ? recs : undefined,
              charts: charts.length > 0 ? charts : undefined,
              ...(nftArtStudio ? { nftArtStudio } : {}),
              ...(a2uiSurfaces.length > 0 ? { a2uiSurfaces } : {}),
              ...(payload.workerTrace ? { workerTrace: payload.workerTrace } : {}),
              ...(firstPendingZkId ? { pendingZkIntentId: firstPendingZkId } : {}),
              animateReveal: true,
              fromLiveTool: true,
            },
          ];
        });
      }

      fetchMarketFeed();
      fetchAgentPortfolio();
      if (
        Array.isArray(payload.steps) &&
        payload.steps.some(
          (s: any) =>
            s?.tool === 'get_agent_wallet_assets' ||
            s?.tool === 'get_wallet_balance' ||
            s?.tool === 'send_asset' ||
            s?.tool === 'swap_on_deepbook' ||
            s?.tool === 'stage_received_assets' ||
            s?.tool === 'buy_from_curve' ||
            s?.tool === 'sell_to_curve'
        )
      ) {
        void isolatedBalanceQuery.refetch();
        void isolatedPortfolioQuery.refetch();
        if (isSettingsView) {
          void isolatedPoliciesQuery.refetch();
        }
      }

      if (payload.updatedVoicePersona) {
        setVoicePersona({
          gender: payload.updatedVoicePersona.gender === 'masculine' ? 'masculine' : 'feminine',
          voiceName:
            payload.updatedVoicePersona.voiceName ||
            (payload.updatedVoicePersona.gender === 'masculine' ? 'Charon' : 'Aoede'),
          diction:
            payload.updatedVoicePersona.dictionStyle ||
            payload.updatedVoicePersona.diction ||
            'conversational',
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
    onTextTurnFallback: (fallbackText) => {
      void sendPromptRef.current(fallbackText, { forceHttpChat: true, skipUserBubble: true });
    },
  });

  isLiveActiveRef.current = isLiveActive;
  isLiveMutedRef.current = isLiveMuted;
  reconnectPersonaRef.current = reconnectWithUpdatedPersona;
  sendTextTurnToLiveRef.current = sendTextTurnToLive;
  syncTextTurnToLiveRef.current = syncTextTurnToLive;
  markConversationContextDirtyRef.current = markConversationContextDirty;
  const stopLiveSessionRef = useRef<(() => void) | null>(null);
  stopLiveSessionRef.current = () => stopLiveSession({ closeSocket: true });

  const shouldHoldScreenWakeLock = Boolean(
    isLiveActive ||
      isStartingMic ||
      isLiveRecovering ||
      aiState === 'thinking' ||
      aiState === 'speaking' ||
      Boolean(liveProgressRun) ||
      pendingZkIntents.length > 0
  );
  const { status: wakeLockStatus, retryAcquire: retryWakeLock } = useScreenWakeLock({
    enabled: keepScreenAwake,
    active: shouldHoldScreenWakeLock,
  });

  async function handleToggleVoiceSetting(
    field: 'echoProtectionEnabled' | 'bargeInEnabled' | 'keepScreenAwake'
  ) {
    const seq = ++voiceSaveSeqRef.current;
    const nextSettings = {
      echoProtectionEnabled:
        field === 'echoProtectionEnabled' ? !echoProtectionEnabled : echoProtectionEnabled,
      bargeInEnabled: field === 'bargeInEnabled' ? !bargeInEnabled : bargeInEnabled,
      keepScreenAwake: field === 'keepScreenAwake' ? !keepScreenAwake : keepScreenAwake,
    };
    setEchoProtectionEnabled(nextSettings.echoProtectionEnabled);
    setBargeInEnabled(nextSettings.bargeInEnabled);
    setKeepScreenAwake(nextSettings.keepScreenAwake);
    voiceDbHydratedRef.current = true;
    if (workspaceUserKey) {
      saveSettingsWorkspace(workspaceUserKey, nextSettings);
    }
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/live-voice/persona`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ voiceSettings: nextSettings }),
      });
      const data = await res.json().catch(() => null);
      if (seq !== voiceSaveSeqRef.current) return;
      if (res.ok && data?.ok && data.voiceSettings) {
        const savedSettings = {
          echoProtectionEnabled: Boolean(data.voiceSettings.echoProtectionEnabled),
          bargeInEnabled: Boolean(data.voiceSettings.bargeInEnabled),
          keepScreenAwake: Boolean(data.voiceSettings.keepScreenAwake),
        };
        setEchoProtectionEnabled(savedSettings.echoProtectionEnabled);
        setBargeInEnabled(savedSettings.bargeInEnabled);
        setKeepScreenAwake(savedSettings.keepScreenAwake);
        if (workspaceUserKey) {
          saveSettingsWorkspace(workspaceUserKey, savedSettings);
        }
        void isolatedPersonaQuery.refetch();
        setVoicePersonaStatus('✓ Preference saved to your account');
      } else {
        setVoicePersonaStatus(data?.error || 'Could not sync voice preference to server.');
      }
    } catch {
      if (seq === voiceSaveSeqRef.current) {
        setVoicePersonaStatus('Network error while syncing voice preference.');
      }
    }
  }

  async function handleSwitchChainNetwork(
    chain: 'sui' | 'solana' | 'stellar',
    nextValue: SuiNetworkId | SolanaClusterId | StellarNetworkId
  ) {
    const prev = chainNetworksRef.current;
    // Block switching to any network that is not yet live/supported — show a clean user-facing message
    const targetDeploy =
      chain === 'sui'
        ? chainDeployments?.sui?.[nextValue as SuiNetworkId]
        : chain === 'solana'
          ? chainDeployments?.solana?.[nextValue as SolanaClusterId]
          : chainDeployments?.stellar?.[nextValue as StellarNetworkId];
    if (targetDeploy && !targetDeploy.configured) {
      const chainName = chain === 'sui' ? 'Sui' : chain === 'solana' ? 'Solana' : 'Stellar';
      const targetLabel =
        chain === 'sui'
          ? formatSuiNetworkLabel(nextValue as SuiNetworkId)
          : chain === 'solana'
            ? formatSolanaClusterLabel(nextValue as SolanaClusterId)
            : formatStellarNetworkLabel(nextValue as StellarNetworkId);
      const currentLabel =
        chain === 'sui'
          ? formatSuiNetworkLabel(prev.sui)
          : chain === 'solana'
            ? formatSolanaClusterLabel(prev.solana)
            : formatStellarNetworkLabel(prev.stellar || 'testnet');
      setChainNetworkStatus(
        `${chainName} ${targetLabel} is not available yet. You're currently on ${chainName} ${currentLabel} — ${targetLabel} will unlock automatically once live.`
      );
      return;
    }

    const optimistic: ChainNetworksState =
      chain === 'sui'
        ? { ...prev, sui: nextValue as SuiNetworkId }
        : chain === 'solana'
          ? { ...prev, solana: nextValue as SolanaClusterId }
          : { ...prev, stellar: nextValue as StellarNetworkId };
    chainNetworksRef.current = optimistic;
    setChainNetworks(optimistic);
    chainNetworksDbHydratedRef.current = true;
    setSavingChainNetwork(chain);
    setChainNetworkStatus(null);
    if (chain === 'sui') {
      setProfileHoldings([]);
      void refreshProfileVaultData(nextValue as SuiNetworkId);
    }
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/chain-networks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(
          chain === 'sui'
            ? { sui: nextValue }
            : chain === 'solana'
              ? { solana: nextValue }
              : { stellar: nextValue }
        ),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data?.chainNetworks) {
        setChainNetworks(prev);
        setChainNetworkStatus(data?.error || 'Could not switch network right now.');
        return;
      }
      const saved: ChainNetworksState = {
        sui:
          data.chainNetworks.sui === 'mainnet' || data.chainNetworks.sui === 'devnet'
            ? data.chainNetworks.sui
            : 'testnet',
        solana:
          data.chainNetworks.solana === 'mainnet-beta' || data.chainNetworks.solana === 'testnet'
            ? data.chainNetworks.solana
            : 'devnet',
        stellar: data.chainNetworks.stellar === 'mainnet' ? 'mainnet' : 'testnet',
      };
      if (data?.deployments) {
        setChainDeployments(data.deployments as ChainDeploymentsMetadata);
      }
      setChainNetworks(saved);
      if (chain === 'sui') {
        void refreshProfileVaultData(saved.sui);
        setChainNetworkStatus(`✓ Switched to Sui ${formatSuiNetworkLabel(saved.sui)}`);
      } else if (chain === 'solana') {
        setChainNetworkStatus(`✓ Switched to Solana ${formatSolanaClusterLabel(saved.solana)}`);
      } else {
        setChainNetworkStatus(`✓ Switched to Stellar ${formatStellarNetworkLabel(saved.stellar)}`);
      }
    } catch {
      setChainNetworks(prev);
      setChainNetworkStatus('Unable to update network right now. Please try again.');
    } finally {
      setSavingChainNetwork(null);
    }
  }

  async function handleSaveVoicePersona(
    previewLiveAfterSave = true,
    overridePersona?: UserVoicePersonaClient
  ) {
    const targetPersona = overridePersona || voicePersona;
    const seq = ++voiceSaveSeqRef.current;
    setSavingVoicePersona(true);
    setVoicePersonaStatus(null);
    if (workspaceUserKey) {
      saveSettingsWorkspace(workspaceUserKey, {
        voicePersona: targetPersona,
        echoProtectionEnabled,
        bargeInEnabled,
        keepScreenAwake,
      });
    }
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/live-voice/persona`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          ...targetPersona,
          dictionStyle: targetPersona.diction,
          voiceSettings: {
            echoProtectionEnabled,
            bargeInEnabled,
            keepScreenAwake,
          },
        }),
      });
      const data = await res.json().catch(() => null);
      if (seq !== voiceSaveSeqRef.current) return;
      if (!res.ok || !data?.ok) {
        setVoicePersonaStatus(
          data?.error || 'Could not save voice & diction profile. Make sure you are signed in.'
        );
        return;
      }
      voiceDbHydratedRef.current = true;
      const savedPersona: UserVoicePersonaClient = data.persona
        ? {
            gender: data.persona.gender === 'masculine' ? 'masculine' : 'feminine',
            voiceName: data.persona.voiceName || targetPersona.voiceName,
            diction:
              (data.persona.dictionStyle || data.persona.diction || targetPersona.diction) as DictionStyleChoice,
            accentLocale: (data.persona.accentLocale || targetPersona.accentLocale) as AccentLocaleChoice,
            customPersona: String(data.persona.customPersona ?? targetPersona.customPersona ?? ''),
          }
        : targetPersona;
      setVoicePersona(savedPersona);
      if (data.voiceSettings && typeof data.voiceSettings === 'object') {
        setEchoProtectionEnabled(Boolean(data.voiceSettings.echoProtectionEnabled));
        setBargeInEnabled(Boolean(data.voiceSettings.bargeInEnabled));
        setKeepScreenAwake(Boolean(data.voiceSettings.keepScreenAwake));
      }
      if (workspaceUserKey) {
        saveSettingsWorkspace(workspaceUserKey, {
          voicePersona: savedPersona,
          echoProtectionEnabled:
            typeof data.voiceSettings?.echoProtectionEnabled === 'boolean'
              ? data.voiceSettings.echoProtectionEnabled
              : echoProtectionEnabled,
          bargeInEnabled:
            typeof data.voiceSettings?.bargeInEnabled === 'boolean'
              ? data.voiceSettings.bargeInEnabled
              : bargeInEnabled,
          keepScreenAwake:
            typeof data.voiceSettings?.keepScreenAwake === 'boolean'
              ? data.voiceSettings.keepScreenAwake
              : keepScreenAwake,
        });
      }
      void isolatedPersonaQuery.refetch();
      const savedName = savedPersona.voiceName;
      const savedGender = savedPersona.gender;
      const previewHandle =
        authSession?.agentCallName ||
        (authSession?.iwalletSuinsName
          ? authSession.iwalletSuinsName.split('.')[0]
          : null) ||
        authSession?.googleName?.split(' ')[0] ||
        'iWallet';
      setVoicePersonaStatus(
        previewLiveAfterSave
          ? `✓ Saved ${savedName} (${savedGender}) — playing sample: "Hello, my name is ${previewHandle}"`
          : `✓ Saved ${savedName} (${savedGender}), diction & voice preferences`
      );
      if (previewLiveAfterSave) {
        // Stay right here in Settings — play a crisp live voice sample without navigating away
        const sampleLine = `Hello, my name is ${previewHandle}.`;
        void reconnectWithUpdatedPersona(
          `[VOICE SAMPLE PREVIEW ONLY: Speak ONLY this exact short greeting naturally in your newly saved voice, accent, and diction — do NOT add any extra words or ask any follow-up questions: "${sampleLine}"]`
        ).then((started) => {
          if (!started && typeof window !== 'undefined' && 'speechSynthesis' in window) {
            try {
              window.speechSynthesis.cancel();
              const utter = new SpeechSynthesisUtterance(sampleLine);
              utter.lang = savedPersona.accentLocale || 'en-US';
              utter.rate = 0.98;
              window.speechSynthesis.speak(utter);
            } catch {
              // ignore browser speech fallback error
            }
          }
        });
      }
    } catch {
      if (seq === voiceSaveSeqRef.current) {
        setVoicePersonaStatus('Network error while saving voice & diction profile.');
      }
    } finally {
      if (seq === voiceSaveSeqRef.current) {
        setSavingVoicePersona(false);
      }
    }
  }

  // Clicking the Mic starts real-time duplex audio; clicking the 3D Orb turns the mic feed OFF
  async function handleVoiceTrigger() {
    if (isLiveActive || isStartingMic) {
      stopLiveSession({
        closeSocket: false,
        statusMessage: 'Mic turned off — tap the mic button whenever you want to speak',
      });
      return;
    }
    const ok = await startLiveSession();
    if (ok) {
      setAudioPermission('granted');
    } else if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'microphone' as PermissionName })
        .then((st) => {
          if (st.state === 'denied') setAudioPermission('denied');
        })
        .catch(() => {});
    }
  }

  const sendPromptRef = useRef(sendVoiceOrChatPrompt);
  sendPromptRef.current = sendVoiceOrChatPrompt;
  const startVoiceRef = useRef(handleVoiceTrigger);
  startVoiceRef.current = handleVoiceTrigger;
  const interruptVoiceRef = useRef(interruptPlayback);
  interruptVoiceRef.current = interruptPlayback;
  const resumeVoiceRef = useRef(resumeAfterInterruption);
  resumeVoiceRef.current = resumeAfterInterruption;
  const retryWakeLockRef = useRef(retryWakeLock);
  retryWakeLockRef.current = retryWakeLock;
  const requestAudioRef = useRef(requestAudioPermission);
  requestAudioRef.current = requestAudioPermission;
  const toggleLiveMuteRef = useRef(toggleLiveMute);
  toggleLiveMuteRef.current = toggleLiveMute;
  const endLiveSessionRef = useRef(endLiveSession);
  endLiveSessionRef.current = endLiveSession;
  const cancelLiveTurnRef = useRef(cancelLiveTurn);
  cancelLiveTurnRef.current = cancelLiveTurn;

  const stableSendPrompt = useCallback((text: string) => {
    setHistoricalWindowMessages(null);
    sendPromptRef.current(text);
  }, []);
  const stableStartVoice = useCallback(() => {
    void startVoiceRef.current();
  }, []);
  const stableToggleLiveMute = useCallback(() => {
    toggleLiveMuteRef.current();
  }, []);
  const stableEndVoice = useCallback(() => {
    endLiveSessionRef.current();
  }, []);
  const stableCancelLiveTurn = useCallback(() => {
    cancelLiveTurnRef.current();
  }, []);
  const stableInterruptVoice = useCallback(() => {
    interruptVoiceRef.current();
  }, []);
  const stableResumeVoice = useCallback(() => {
    void retryWakeLockRef.current();
    void resumeVoiceRef.current();
  }, []);
  const stableRetryWakeLock = useCallback(() => {
    void retryWakeLockRef.current();
  }, []);
  const stableRequestAudio = useCallback(() => requestAudioRef.current(), []);
  const handleOpenMarketDrawer = useCallback(() => setActiveDrawer('market'), []);

  const handleUnstageLegacyBagToVaultAddress = useCallback(async () => {
    if (unstagingVault) return;
    setUnstagingVault(true);
    setUnstageVaultStatus(null);
    try {
      const data = await unstageLegacyVaultBalances();
      if (data.alreadyClear) {
        setUnstageVaultStatus({
          kind: 'info',
          text: 'All vault balances are already directly visible at your IIdentityV2 address on Suiscan.',
        });
      } else {
        setUnstageVaultStatus({
          kind: 'success',
          text: `Surfaced ${data.unstagedAssets.length || 1} legacy Bag balance(s) directly onto your IIdentityV2 address on Suiscan.`,
          txUrl: data.suiscanUrl || undefined,
        });
        void fetchAgentPortfolio(undefined, false);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setUnstageVaultStatus({
        kind: 'error',
        text: msg.replace(/^MOVE_V4_UPGRADE_REQUIRED:\s*/i, ''),
      });
    } finally {
      setUnstagingVault(false);
    }
  }, [unstagingVault]);

  const toggleReceiptDetailsForTurn = useCallback((turnKey: string) => {
    setExpandedReceiptTurnKeys((prev) => ({
      ...prev,
      [turnKey]: !prev[turnKey],
    }));
  }, []);

  const renderTurnReceiptsCallback = useCallback(
    (
      recs: ExecutionReceipt[],
      turnKey?: string,
      isSearchFocused = false,
      turnCreatedAtMs?: number
    ) => {
      const txLinks = recs.flatMap((rec) =>
        (rec.transactions || [])
          .filter((tx) => Boolean(tx?.suiscanUrl))
          .map((tx) => ({
            label: tx.label || 'View on Suiscan',
            digest: tx.digest || '',
            url: tx.suiscanUrl,
            isCurve: rec.type === 'LAUNCH' || rec.type === 'BUY' || rec.type === 'SELL',
          }))
      );

      const galleryItems: Array<{
        key: string;
        name: string;
        imageUrl: string;
        edition?: number;
        suiscanUrl?: string;
        priceSui?: number | null;
      }> = [];
      const seenImgKeys = new Set<string>();
      for (const rec of recs) {
        if (Array.isArray(rec.previewItems) && rec.previewItems.length > 0) {
          for (const item of rec.previewItems) {
            const k = item.id || item.imageUrl;
            if (!item.imageUrl || seenImgKeys.has(k)) continue;
            seenImgKeys.add(k);
            galleryItems.push({
              key: k,
              name: item.name,
              imageUrl: resolveDisplayArtworkUrl(item.imageUrl),
              edition: item.edition,
              suiscanUrl: item.suiscanUrl,
              priceSui: item.priceSui,
            });
          }
        } else if (Array.isArray(rec.previewImageUrls) && rec.previewImageUrls.length > 0) {
          const objLinks = (rec.objects || []).filter((o) =>
            /nft/i.test(String(o.label || '')) && !/collection/i.test(String(o.label || ''))
          );
          rec.previewImageUrls.forEach((rawImg, idx) => {
            if (!rawImg || seenImgKeys.has(rawImg)) return;
            seenImgKeys.add(rawImg);
            galleryItems.push({
              key: `${rawImg}-${idx}`,
              name: rec.previewImageUrls!.length > 1 ? `Edition #${idx + 1}` : rec.title.replace(/^[^—]+—\s*/, ''),
              imageUrl: resolveDisplayArtworkUrl(rawImg),
              edition: idx + 1,
              suiscanUrl: objLinks[idx]?.suiscanUrl || objLinks[0]?.suiscanUrl,
            });
          });
        }
      }

      if (txLinks.length === 0 && galleryItems.length === 0) return null;
      const hasCurve = txLinks.some((t) => t.isCurve);
      const resolvedKey =
        turnKey || txLinks[0]?.digest || txLinks[0]?.url || galleryItems[0]?.key || 'receipt';
      const isExpanded = Boolean(expandedReceiptTurnKeys[resolvedKey]);
      const primaryDigest = txLinks[0]?.digest || '';

      return (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            gap: 10,
            width: '100%',
            marginTop: 4,
          }}
        >
          {galleryItems.length > 0 && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  galleryItems.length === 1
                    ? 'minmax(140px, 180px)'
                    : 'repeat(auto-fill, minmax(112px, 1fr))',
                gap: 10,
                width: '100%',
                maxWidth: galleryItems.length === 1 ? 180 : 620,
              }}
            >
              {galleryItems.slice(0, 12).map((item) => {
                const CardTag: any = item.suiscanUrl ? 'a' : 'div';
                return (
                  <CardTag
                    key={item.key}
                    {...(item.suiscanUrl
                      ? {
                          href: item.suiscanUrl,
                          target: '_blank',
                          rel: 'noreferrer',
                          title: `${item.name} — View on Suiscan`,
                        }
                      : {})}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      borderRadius: 14,
                      overflow: 'hidden',
                      background: studioTheme.isDark ? '#14141a' : '#ffffff',
                      border: `1px solid ${studioTheme.isDark ? '#262630' : '#e5e7eb'}`,
                      boxShadow: studioTheme.isDark
                        ? '0 6px 18px rgba(0, 0, 0, 0.38)'
                        : '0 2px 10px rgba(15, 23, 42, 0.06)',
                      textDecoration: 'none',
                      color: studioTheme.textPrimary,
                    }}
                  >
                    <div
                      style={{
                        position: 'relative',
                        width: '100%',
                        aspectRatio: '1 / 1',
                        background: studioTheme.isDark ? '#0e0e12' : '#f3f4f6',
                        overflow: 'hidden',
                      }}
                    >
                      <img
                        src={item.imageUrl}
                        alt={item.name}
                        loading="lazy"
                        style={{
                          width: '100%',
                          height: '100%',
                          objectFit: 'cover',
                          display: 'block',
                        }}
                      />
                      {typeof item.edition === 'number' && (
                        <span
                          style={{
                            position: 'absolute',
                            top: 6,
                            right: 6,
                            padding: '2px 6px',
                            borderRadius: 999,
                            fontSize: 9.5,
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                            fontWeight: 700,
                            background: studioTheme.isDark
                              ? 'rgba(14, 14, 18, 0.84)'
                              : 'rgba(255, 255, 255, 0.92)',
                            border: `1px solid ${studioTheme.isDark ? '#2a2a34' : '#e5e7eb'}`,
                            color: studioTheme.isDark ? '#e4e4e7' : '#111827',
                          }}
                        >
                          #{item.edition}
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        padding: '6px 8px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 4,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 600,
                          color: studioTheme.textPrimary,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {item.name.replace(/#1\s+#(\d+)/, '#$1')}
                      </span>
                      {typeof item.priceSui === 'number' && item.priceSui > 0 && (
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 700,
                            color: studioTheme.isDark ? '#34d399' : '#047857',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.priceSui} SUI
                        </span>
                      )}
                    </div>
                  </CardTag>
                );
              })}
            </div>
          )}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 7,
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
                  padding: '4.5px 11px',
                  borderRadius: 999,
                  background: studioTheme.isDark ? '#18181f' : '#f8f9fb',
                  border: `1px solid ${studioTheme.isDark ? '#2a2a34' : '#e5e7eb'}`,
                  color: studioTheme.isDark ? '#f4f4f5' : '#111827',
                  fontSize: 11.5,
                  fontWeight: 550,
                  textDecoration: 'none',
                  letterSpacing: '0.005em',
                }}
              >
                <span style={{ color: studioTheme.isDark ? '#34d399' : '#059669', fontWeight: 700 }}>✓</span>
                <span>{txLinks.length > 1 ? tx.label : 'View on Suiscan'} ↗</span>
              </a>
            ))}
            <button
              type="button"
              onClick={() => toggleReceiptDetailsForTurn(resolvedKey)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '4.5px 10.5px',
                borderRadius: 999,
                background: isExpanded
                  ? studioTheme.isDark
                    ? '#23232c'
                    : '#f3f4f6'
                  : studioTheme.isDark
                    ? '#14141a'
                    : '#ffffff',
                border: isExpanded
                  ? `1px solid ${studioTheme.isDark ? '#3a3a46' : '#cfd3dc'}`
                  : `1px solid ${studioTheme.isDark ? '#262630' : '#e5e7eb'}`,
                color: isExpanded ? studioTheme.textPrimary : studioTheme.textSecondary,
                fontSize: 11.5,
                fontWeight: 500,
                cursor: 'pointer',
              }}
              title={isExpanded ? 'Hide receipt details' : 'Inspect full on-chain receipt inline'}
            >
              <span>{isExpanded ? 'Hide Details' : 'Details'}</span>
            </button>
            {isSearchFocused && primaryDigest && !isExpanded && (
              <span
                style={{
                  padding: '3.5px 9px',
                  borderRadius: 999,
                  background: studioTheme.isDark ? '#1c1c24' : '#f3f4f6',
                  border: `1px solid ${studioTheme.isDark ? '#32323e' : '#d1d5db'}`,
                  color: studioTheme.textSecondary,
                  fontSize: 10.5,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                }}
                title={primaryDigest}
              >
                {shortDigest(primaryDigest)}
              </span>
            )}
            {hasCurve && (
              <button
                type="button"
                onClick={handleOpenMarketDrawer}
                style={{
                  background: studioTheme.isDark ? '#14141a' : '#ffffff',
                  border: `1px solid ${studioTheme.isDark ? '#262630' : '#e5e7eb'}`,
                  color: studioTheme.textPrimary,
                  padding: '4.5px 11px',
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
          {isExpanded && (
            <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {recs.map((rec, rIdx) => (
                <ReceiptCard
                  key={`${resolvedKey}-card-${rIdx}`}
                  receipt={rec}
                  turnCreatedAtMs={turnCreatedAtMs}
                  onDismiss={() => toggleReceiptDetailsForTurn(resolvedKey)}
                  onOpenMarket={handleOpenMarketDrawer}
                />
              ))}
            </div>
          )}
        </div>
      );
    },
    [expandedReceiptTurnKeys, handleOpenMarketDrawer, studioTheme, toggleReceiptDetailsForTurn]
  );

  // =========================================================================
  // CHAT ROOM SEARCH (Hybrid Local Instant + Server Message DAG Index)
  // =========================================================================
  const stageDisplayMessages = historicalWindowMessages ?? messages;

  const localChatSearchCounts = React.useMemo(
    () => countChatSearchCategories(messages),
    [messages]
  );

  const mergedChatSearchCounts = React.useMemo<ChatSearchCategoryCounts>(() => {
    if (!serverSearchCounts) return localChatSearchCounts;
    return {
      all: Math.max(localChatSearchCounts.all, serverSearchCounts.all),
      transactions: Math.max(localChatSearchCounts.transactions, serverSearchCounts.transactions),
      transfers: Math.max(localChatSearchCounts.transfers, serverSearchCounts.transfers),
      swaps: Math.max(localChatSearchCounts.swaps, serverSearchCounts.swaps),
      launches: Math.max(localChatSearchCounts.launches, serverSearchCounts.launches),
      charts: Math.max(localChatSearchCounts.charts, serverSearchCounts.charts),
    };
  }, [localChatSearchCounts, serverSearchCounts]);

  const localChatSearchResults = React.useMemo(() => {
    if (!chatSearchOpen) return [];
    return searchChatMessages(messages, chatSearchQuery, chatSearchFilter);
  }, [chatSearchOpen, messages, chatSearchQuery, chatSearchFilter]);

  const chatSearchResults = React.useMemo(() => {
    if (!chatSearchOpen) return [];
    return mergeLocalAndServerSearchHits(localChatSearchResults, serverSearchHits, messages);
  }, [chatSearchOpen, localChatSearchResults, serverSearchHits, messages]);

  const matchedChatTurnKeys = React.useMemo(() => {
    const set = new Set<string>();
    if (!chatSearchOpen) return set;
    for (const r of chatSearchResults) {
      set.add(r.turnKey);
      if (r.nodeId) set.add(r.nodeId);
    }
    return set;
  }, [chatSearchOpen, chatSearchResults]);

  // Reset search state cleanly on logout or navigating to Settings
  useEffect(() => {
    if (!authSession || isSettingsView) {
      setChatSearchOpen(false);
      setHistoricalWindowMessages(null);
      setServerSearchHits([]);
    }
  }, [authSession, isSettingsView]);

  // Query local device `chat_search_index` (`iwallet-chat-dag-v1` IndexedDB) when search is active
  useEffect(() => {
    if (!chatSearchOpen || !authSession || isSettingsView || !localChatRoomKey) return;

    const hasInput = Boolean(chatSearchQuery.trim()) || chatSearchFilter !== 'all';
    let cancelled = false;
    const delayMs = chatSearchQuery.trim() ? 35 : 10;

    const timer = setTimeout(() => {
      if (hasInput) setServerSearchLoading(true);
      void getLocalChatDagEngine()
        .searchIndex({
          roomKey: localChatRoomKey,
          query: chatSearchQuery,
          filter: chatSearchFilter,
          limit: 50,
        })
        .then((res) => {
          if (cancelled) return;
          setServerSearchReady(Boolean(res.schemaReady));
          if (res.counts) setServerSearchCounts(res.counts);
          if (res.schemaReady && hasInput) {
            setServerSearchHits(res.results || []);
          } else {
            setServerSearchHits([]);
          }
        })
        .finally(() => {
          if (!cancelled) setServerSearchLoading(false);
        });
    }, delayMs);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [chatSearchOpen, authSession, isSettingsView, localChatRoomKey, chatSearchQuery, chatSearchFilter, messages.length]);

  const handlePrefetchArchiveHit = useCallback(
    (index: number) => {
      const hit = chatSearchResults[index];
      if (!hit || !hit.isHistoricalArchive || !hit.nodeId || !localChatRoomKey) return;
      const nodeId = hit.nodeId;
      if (
        archiveWindowCacheRef.current.has(nodeId) ||
        archivePrefetchInFlightRef.current.has(nodeId)
      ) {
        return;
      }
      archivePrefetchInFlightRef.current.add(nodeId);
      void getLocalChatDagEngine()
        .getDagWindow({
          roomKey: localChatRoomKey,
          aroundNodeId: nodeId,
          before: 20,
          after: 20,
        })
        .then((win) => {
          if (win?.schemaReady && Array.isArray(win.messages) && win.messages.length > 0) {
            const sanitized = sanitizeHydratedMessages(win.messages as ChatMessage[]);
            if (archiveWindowCacheRef.current.size >= 24) {
              const oldestKey = archiveWindowCacheRef.current.keys().next().value;
              if (oldestKey) archiveWindowCacheRef.current.delete(oldestKey);
            }
            archiveWindowCacheRef.current.set(nodeId, {
              focusNodeId: win.focusNodeId || nodeId,
              messages: sanitized,
            });
          }
        })
        .finally(() => {
          archivePrefetchInFlightRef.current.delete(nodeId);
        });
    },
    [chatSearchResults, localChatRoomKey]
  );

  const jumpToSearchResultAt = useCallback(
    async (index: number) => {
      if (index < 0 || index >= chatSearchResults.length) return;
      const hit = chatSearchResults[index];
      if (!hit) return;

      // Fast path: target turn is already mounted in the live stage -> scroll synchronously (<16ms)!
      if (!hit.isHistoricalArchive && !historicalWindowMessages) {
        stageRef.current?.jumpToTurn(hit.turnKey);
      }

      setChatSearchActiveIdx(index);

      if (hit.isHistoricalArchive && hit.nodeId && localChatRoomKey) {
        const cached = archiveWindowCacheRef.current.get(hit.nodeId);
        if (cached) {
          setHistoricalWindowMessages(cached.messages);
          setChatSearchJumpTurnKey(cached.focusNodeId);
          setChatSearchJumpNonce((n) => n + 1);
          return;
        }
        setLoadingArchiveWindow(true);
        try {
          const win = await getLocalChatDagEngine().getDagWindow({
            roomKey: localChatRoomKey,
            aroundNodeId: hit.nodeId,
            before: 20,
            after: 20,
          });
          if (win?.schemaReady && Array.isArray(win.messages) && win.messages.length > 0) {
            const sanitized = sanitizeHydratedMessages(win.messages as ChatMessage[]);
            const focusId = win.focusNodeId || hit.nodeId;
            archiveWindowCacheRef.current.set(hit.nodeId, {
              focusNodeId: focusId,
              messages: sanitized,
            });
            setHistoricalWindowMessages(sanitized);
            setChatSearchJumpTurnKey(focusId);
            setChatSearchJumpNonce((n) => n + 1);
            return;
          }
        } finally {
          setLoadingArchiveWindow(false);
        }
      } else if (historicalWindowMessages) {
        // Hit lives in the active live viewport; return to live messages before scrolling
        setHistoricalWindowMessages(null);
      }

      setChatSearchJumpTurnKey(hit.turnKey);
      setChatSearchJumpNonce((n) => n + 1);
    },
    [chatSearchResults, historicalWindowMessages, localChatRoomKey]
  );

  const handleStepSearchResult = useCallback(
    (delta: -1 | 1) => {
      if (chatSearchResults.length === 0) return;
      const base = chatSearchActiveIdx < 0 ? (delta > 0 ? -1 : 0) : chatSearchActiveIdx;
      const nextIdx = (base + delta + chatSearchResults.length) % chatSearchResults.length;
      void jumpToSearchResultAt(nextIdx);
    },
    [chatSearchResults.length, chatSearchActiveIdx, jumpToSearchResultAt]
  );

  const handleOpenChatSearch = useCallback(() => {
    setSidebarOpen(true);
    setSidebarPanelMode('chats');
    setChatSearchOpen(true);
  }, []);

  const handleReturnToLatestFromStage = useCallback(() => {
    setHistoricalWindowMessages(null);
    setChatSearchJumpTurnKey(null);
  }, []);

  const handlePrepareChatOwnerSend = useCallback(async () => {
    if (!pendingOwnerSend) return;
    setOwnerSendBusy(true);
    setOwnerSendError(null);
    try {
      const prepared = await prepareOwnerDirectSend({
        recipientAddress: pendingOwnerSend.recipientAddress,
        asset: pendingOwnerSend.symbol || 'SUI',
        amount: pendingOwnerSend.amount,
        amountRaw: pendingOwnerSend.amountRaw,
      });
      setPendingOwnerSend({
        mode: 'prepared',
        ...prepared,
      });
    } catch (err) {
      setOwnerSendError(err instanceof Error ? err.message : String(err));
    } finally {
      setOwnerSendBusy(false);
    }
  }, [pendingOwnerSend]);

  const handleAuthorizeChatOwnerSend = useCallback(async () => {
    if (!pendingOwnerSend?.sendTicket || !pendingOwnerSend?.txBytesBase64) return;
    if (!authSession?.passkeyPublicKey) {
      setOwnerSendError(
        'Passkey public key missing on this session. Recover your Passkey in Settings first.'
      );
      return;
    }
    setOwnerSendBusy(true);
    setOwnerSendError(null);
    try {
      const passkeySignature = await signSponsoredPasskeyTransaction(
        pendingOwnerSend.txBytesBase64,
        authSession.passkeyPublicKey
      );
      const res = await executeOwnerDirectSend({
        sendTicket: pendingOwnerSend.sendTicket,
        txBytesBase64: pendingOwnerSend.txBytesBase64,
        passkeySignature,
      });
      setPendingOwnerSend(null);
      const isBulkDone = Boolean(res.isBulk && Array.isArray(res.bulkRecipients) && res.bulkRecipients.length > 0);
      updateMessagesForConversation(activeConversationIdRef.current, (prev) => {
        const msgMs = nextMonotonicChatTimestampMs(prev[prev.length - 1]?.createdAtMs);
        return [
          ...prev,
          {
            id: createChatMsgId(),
            createdAtMs: msgMs,
            role: 'agent',
            text: isBulkDone
              ? `Bulk paid ${res.amountFormatted} across ${res.bulkRecipients!.length} recipients in 1 atomic Passkey transaction.`
              : `Sent ${res.amountFormatted} to ${res.recipientDisplay} via Passkey Direct Send.`,
            receipt: res.receipt,
            receipts: res.receipt ? [res.receipt] : undefined,
            timestamp: formatTurnClockTime(new Date(msgMs)),
          },
        ];
      });
      void fetchAgentPortfolio();
      void refreshProfileVaultData();
    } catch (err) {
      setOwnerSendError(err instanceof Error ? err.message : String(err));
    } finally {
      setOwnerSendBusy(false);
    }
  }, [pendingOwnerSend, authSession?.passkeyPublicKey]);

  const handleAuthorizeChatTrustedRecipient = useCallback(async () => {
    if (!pendingTrustedRecipient?.trustTicket || !pendingTrustedRecipient?.txBytesBase64) return;
    if (!authSession?.passkeyPublicKey) {
      setTrustedRecipientError(
        'Passkey public key missing on this session. Recover your Passkey in Settings first.'
      );
      return;
    }
    setTrustedRecipientBusy(true);
    setTrustedRecipientError(null);
    try {
      const passkeySignature = await signSponsoredPasskeyTransaction(
        pendingTrustedRecipient.txBytesBase64,
        authSession.passkeyPublicKey
      );
      const res = await executeTrustedRecipientUpdate({
        trustTicket: pendingTrustedRecipient.trustTicket,
        txBytesBase64: pendingTrustedRecipient.txBytesBase64,
        passkeySignature,
      });
      setPendingTrustedRecipient(null);
      if (Array.isArray(res.trustedRecipients)) {
        setTrustedRecipients(res.trustedRecipients);
      }
      updateMessagesForConversation(activeConversationIdRef.current, (prev) => {
        const msgMs = nextMonotonicChatTimestampMs(prev[prev.length - 1]?.createdAtMs);
        return [
          ...prev,
          {
            id: createChatMsgId(),
            createdAtMs: msgMs,
            role: 'agent',
            text:
              res.action === 'remove'
                ? `Removed ${res.recipientDisplay} from your on-chain Trusted Allowlist.`
                : `Added ${res.recipientDisplay} to your on-chain Trusted Allowlist — future sends to this address will execute autonomously without Passkey validation.`,
            receipt: res.receipt,
            receipts: res.receipt ? [res.receipt] : undefined,
            timestamp: formatTurnClockTime(new Date(msgMs)),
          },
        ];
      });
      void refreshProfileVaultData();
    } catch (err) {
      setTrustedRecipientError(err instanceof Error ? err.message : String(err));
    } finally {
      setTrustedRecipientBusy(false);
    }
  }, [pendingTrustedRecipient, authSession?.passkeyPublicKey]);

  const handleAuthorizeSolanaPtbPolicy = useCallback(async () => {
    if (!pendingSolanaPtbPolicy?.policyTicket || !pendingSolanaPtbPolicy?.unsignedTransactionBase64) {
      return;
    }
    setSolanaPtbPolicyBusy(true);
    setSolanaPtbPolicyError(null);
    try {
      // 1. Require real WebAuthn Passkey biometric approval before any spend-cap / policy signature.
      const passkeySignature = await signSolanaPasskeyApproval({
        passkeyPublicKey: authSession?.passkeyPublicKey,
        challengeMessage: pendingSolanaPtbPolicy.challengeMessage,
      });

      // 2. Sign the V0 PolicyConfig transaction locally using the user's on-device Solana owner keypair.
      const owner =
        solanaVault.deviceOwner ||
        getOrCreateDeviceSolanaOwner(workspaceUserKey || authSession?.gmail || 'default');
      if (owner.ownerAddress !== pendingSolanaPtbPolicy.authority) {
        throw new Error(
          `Passkey verified, but this policy authority (${pendingSolanaPtbPolicy.authority.slice(0, 6)}…${pendingSolanaPtbPolicy.authority.slice(-4)}) does not match your device Solana owner (${owner.ownerAddress.slice(0, 6)}…${owner.ownerAddress.slice(-4)}).`
        );
      }
      const signedTransactionBase64 = signSolanaVersionedTxOnDevice(
        owner.keypair,
        pendingSolanaPtbPolicy.unsignedTransactionBase64
      );

      // 3. Submit Passkey-approved + authority-signed transaction to backend commit endpoint.
      const res = await fetch(`${getBackendBaseUrl()}/api/solana/ptb/policy/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          policyTicket: pendingSolanaPtbPolicy.policyTicket,
          passkeySignature,
          signedTransactionBase64,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.committedOnChain) {
        throw new Error(
          json?.error ||
            json?.message ||
            'Passkey verified, but on-chain Solana PTB policy commit failed.'
        );
      }

      const capFormatted = Number.isFinite(Number(pendingSolanaPtbPolicy.maxSpendCap))
        ? Number(pendingSolanaPtbPolicy.maxSpendCap).toLocaleString('en-US')
        : pendingSolanaPtbPolicy.maxSpendCap;
      const explorerLink =
        typeof json?.explorerUrl === 'string' && json.explorerUrl
          ? ` ([View on Solana Explorer](${json.explorerUrl}))`
          : '';
      const sponsoredTag = json?.sponsored ? ' (0 gas sponsored)' : '';
      const clusterQuery =
        pendingSolanaPtbPolicy.cluster === 'mainnet-beta'
          ? ''
          : `?cluster=${encodeURIComponent(pendingSolanaPtbPolicy.cluster || 'devnet')}`;
      const ptbCommitReceipt: ExecutionReceipt | null =
        typeof json?.signature === 'string' && json.signature.trim()
          ? {
              type: 'POLICY',
              title: `Solana PTB Policy ${pendingSolanaPtbPolicy.action === 'init' ? 'Initialized' : 'Updated'} On-Chain`,
              subtitle: `Pinocchio 0.12 PTB Router • WebAuthn Passkey Verified${json?.sponsored ? ' • 0 Gas Sponsored' : ''}`,
              status: 'CONFIRMED',
              timestamp: new Date().toISOString(),
              summarySteps: [
                `Max Spend Cap: ${capFormatted} lamports/base units`,
                `Whitelisted Programs: ${pendingSolanaPtbPolicy.whitelistedPrograms.length} target programs${pendingSolanaPtbPolicy.paused ? ' (PAUSED)' : ''}`,
              ],
              metrics: [
                { label: 'Action', value: pendingSolanaPtbPolicy.action === 'init' ? 'InitPolicy' : 'UpdatePolicy' },
                { label: 'Spend Cap', value: String(capFormatted) },
                { label: 'Cluster', value: String(pendingSolanaPtbPolicy.cluster || 'devnet') },
              ],
              transactions: [
                {
                  label: `Solana ${pendingSolanaPtbPolicy.cluster || 'devnet'} Policy Tx`,
                  digest: json.signature.trim(),
                  suiscanUrl:
                    typeof json?.explorerUrl === 'string' && json.explorerUrl.trim()
                      ? json.explorerUrl.trim()
                      : `https://explorer.solana.com/tx/${json.signature.trim()}${clusterQuery}`,
                },
              ],
              objects: [
                ...(pendingSolanaPtbPolicy.policyPda
                  ? [
                      {
                        label: 'PTB PolicyConfig PDA',
                        id: pendingSolanaPtbPolicy.policyPda,
                        suiscanUrl: `https://explorer.solana.com/address/${pendingSolanaPtbPolicy.policyPda}${clusterQuery}`,
                      },
                    ]
                  : []),
              ],
            }
          : null;
      setPendingSolanaPtbPolicy(null);
      updateMessagesForConversation(activeConversationIdRef.current, (prev) => {
        const msgMs = nextMonotonicChatTimestampMs(prev[prev.length - 1]?.createdAtMs);
        return [
          ...prev,
          {
            id: createChatMsgId(),
            createdAtMs: msgMs,
            role: 'agent',
            text: `Passkey approved! Your Solana PTB policy has been ${
              pendingSolanaPtbPolicy.action === 'init' ? 'initialized' : 'updated'
            } on-chain with spend cap ${capFormatted}${
              pendingSolanaPtbPolicy.paused ? ' (paused)' : ''
            }${sponsoredTag}.${explorerLink}`,
            ...(ptbCommitReceipt ? { receipts: [ptbCommitReceipt] } : {}),
            timestamp: formatTurnClockTime(new Date(msgMs)),
          },
        ];
      });
    } catch (err) {
      setSolanaPtbPolicyError(err instanceof Error ? err.message : String(err));
    } finally {
      setSolanaPtbPolicyBusy(false);
    }
  }, [pendingSolanaPtbPolicy, authSession, solanaVault.deviceOwner, workspaceUserKey]);

  const handleExecutePendingStellarZkIntent = useCallback(async () => {
    if (!pendingStellarZkIntent) return;
    setStellarZkIntentBusy(true);
    setStellarZkIntentError(null);
    try {
      const intent = pendingStellarZkIntent;
      const proof = await proveStellarWithdrawOnDevice({
        ownerAddress: intent.ownerAddress,
        vaultContractId: intent.vaultContractId,
        tokenContractId: intent.tokenContractId,
        recipientAddress: intent.recipientAddress,
        amountBaseUnits: BigInt(intent.amountBaseUnits),
      });

      const res = await fetch(`${getBackendBaseUrl()}/api/stellar/vault/execute-zk-withdraw`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerAddress: intent.ownerAddress,
          tokenContractId: intent.tokenContractId,
          recipientAddress: intent.recipientAddress,
          amountBaseUnits: intent.amountBaseUnits,
          decimals: intent.decimals,
          symbol: intent.symbol,
          nonceHex: proof.nonceHex,
          proofAHex: proof.proofAHex,
          proofBHex: proof.proofBHex,
          proofCHex: proof.proofCHex,
          network: intent.network,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        throw new Error(json?.message || json?.error || 'Stellar BN254 Groth16 transfer rejected.');
      }

      const txHash = String(json.txHash || '');
      const explorerUrl = String(json.explorerUrl || '');
      const stellarReceipt: ExecutionReceipt = {
        type: 'TRANSFER',
        title: `Stellar ${intent.symbol} ZK Transfer Confirmed`,
        subtitle: `Soroban Native BN254 Groth16 • 0 Gas Fee • Stellar ${intent.network}`,
        status: 'CONFIRMED',
        timestamp: new Date().toISOString(),
        summarySteps: [
          `Sent ${intent.amountUi} ${intent.symbol} to ${intent.shortRecipient} via on-chain BN254 pairing check`,
          `Isolated Vault: ${intent.vaultContractId.slice(0, 8)}…${intent.vaultContractId.slice(-6)}`,
        ],
        metrics: [
          { label: 'Amount', value: `${intent.amountUi} ${intent.symbol}` },
          { label: 'Recipient', value: intent.shortRecipient },
          { label: 'Network', value: `Stellar ${intent.network}` },
          { label: 'Gas Paid', value: '0 XLM' },
        ],
        transactions: txHash
          ? [
              {
                label: `Stellar ${intent.network} ZK Withdraw Tx`,
                digest: txHash,
                suiscanUrl: explorerUrl,
              },
            ]
          : [],
        objects: intent.explorerVaultUrl
          ? [
              {
                label: 'Stellar ZK Vault Contract',
                id: intent.vaultContractId,
                suiscanUrl: intent.explorerVaultUrl,
              },
            ]
          : [],
      };

      setPendingStellarZkIntent(null);
      void stellarVault.refreshStellarVault();
      const linkText = explorerUrl ? ` [Stellar Expert](${explorerUrl})` : '';
      updateMessagesForConversation(activeConversationIdRef.current, (prev) => {
        const msgMs = nextMonotonicChatTimestampMs(prev[prev.length - 1]?.createdAtMs);
        return [
          ...prev,
          {
            id: createChatMsgId(),
            createdAtMs: msgMs,
            role: 'agent',
            text: `Sent ${intent.amountUi} ${intent.symbol} to ${intent.shortRecipient} via Soroban native BN254 Groth16 proof (0 gas fee).${linkText}`,
            receipts: [stellarReceipt],
            timestamp: formatTurnClockTime(new Date(msgMs)),
          },
        ];
      });
    } catch (err) {
      setStellarZkIntentError(err instanceof Error ? err.message : String(err));
    } finally {
      setStellarZkIntentBusy(false);
    }
  }, [pendingStellarZkIntent, stellarVault]);

  const handlePrepareTrustFromOwnerSend = useCallback(async () => {
    const target = pendingOwnerSend?.recipientAddress;
    if (!target) return;
    setOwnerSendBusy(true);
    setOwnerSendError(null);
    try {
      const prepared = await prepareTrustedRecipientUpdate({
        action: 'add',
        recipient: target,
      });
      setPendingTrustedRecipient(prepared);
      setTrustedRecipientError(null);
    } catch (err) {
      setOwnerSendError(err instanceof Error ? err.message : String(err));
    } finally {
      setOwnerSendBusy(false);
    }
  }, [pendingOwnerSend?.recipientAddress]);

  const handleProfileTrustedRecipientAction = useCallback(
    async (action: 'add' | 'remove', rawRecipient: string) => {
      const target = rawRecipient.trim();
      if (!target) {
        setTrustedAllowlistError('Enter a Sui address (0x...), @username, .iwallet.sui, or .sui domain.');
        return;
      }
      if (!authSession?.passkeyPublicKey) {
        setTrustedAllowlistError(
          'Passkey public key missing on this session. Recover your Passkey in Settings first.'
        );
        return;
      }
      setTrustedAllowlistBusy(true);
      setTrustedAllowlistError(null);
      setTrustedAllowlistSuccess(null);
      try {
        const prepared = await prepareTrustedRecipientUpdate({ action, recipient: target });
        const passkeySignature = await signSponsoredPasskeyTransaction(
          prepared.txBytesBase64,
          authSession.passkeyPublicKey
        );
        const res = await executeTrustedRecipientUpdate({
          trustTicket: prepared.trustTicket,
          txBytesBase64: prepared.txBytesBase64,
          passkeySignature,
        });
        if (Array.isArray(res.trustedRecipients)) {
          setTrustedRecipients(res.trustedRecipients);
        }
        if (action === 'add') {
          setNewTrustedRecipientInput('');
          setTrustedAllowlistSuccess(
            `Added ${res.recipientDisplay} — future sends won't require Passkey validation.`
          );
        } else {
          setTrustedAllowlistSuccess(`Removed ${res.recipientDisplay} from Trusted Allowlist.`);
        }
        void refreshProfileVaultData();
      } catch (err) {
        setTrustedAllowlistError(err instanceof Error ? err.message : String(err));
      } finally {
        setTrustedAllowlistBusy(false);
      }
    },
    [authSession?.passkeyPublicKey]
  );

  const renderActiveOverlayCardsCallback = useCallback(() => {
    const confirmTargetDisplay = pendingConfirmation
      ? pendingConfirmation.recipientType === 'external_address'
        ? pendingConfirmation.shortAddress || shortAddr(pendingConfirmation.targetAddress || pendingConfirmation.domain)
        : pendingConfirmation.recipientType === 'external_suins'
          ? `${pendingConfirmation.domain}${pendingConfirmation.shortAddress ? ` (${pendingConfirmation.shortAddress})` : ''}`
          : `${pendingConfirmation.handle} (${pendingConfirmation.domain})`
      : '';
    return (
      <div className="iw-light-adapt" style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
        {/* Sleek Frosted Pill Recipient Confirmation Actions (On-Platform Fuzzy & Off-Platform External Preview) */}
        {pendingConfirmation && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
              marginTop: 4,
              padding: pendingConfirmation.isExternal ? '10px 13px' : 0,
              borderRadius: pendingConfirmation.isExternal ? 14 : 0,
              background: pendingConfirmation.isExternal ? 'rgba(18, 22, 34, 0.86)' : 'transparent',
              border: pendingConfirmation.isExternal
                ? '1px solid rgba(251, 52, 1, 0.42)'
                : 'none',
            }}
          >
            {pendingConfirmation.isExternal && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                  fontSize: 11.5,
                  color: '#ffddd1',
                }}
              >
                <span style={{ fontWeight: 700 }}>
                  {pendingConfirmation.recipientType === 'external_suins'
                    ? '↗ External SuiNS Wallet'
                    : '↗ External Sui Address'}
                </span>
                <code
                  title={pendingConfirmation.targetAddress || pendingConfirmation.domain}
                  style={{
                    fontSize: 11,
                    color: '#fff1ec',
                    background: 'rgba(0, 0, 0, 0.32)',
                    padding: '2px 8px',
                    borderRadius: 999,
                  }}
                >
                  {confirmTargetDisplay}
                </code>
              </div>
            )}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <button
                type="button"
                disabled={aiState === 'thinking'}
                onClick={() =>
                  void sendPromptRef.current(
                    pendingConfirmation.isExternal
                      ? 'yes'
                      : `Yes, send ${pendingConfirmation.amount ? `${pendingConfirmation.amount} ` : ''}${pendingConfirmation.asset} to ${pendingConfirmation.domain}`
                  )
                }
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 7,
                  padding: '6px 14px',
                  borderRadius: 999,
                  background: pendingConfirmation.isExternal
                    ? 'linear-gradient(135deg, rgba(251, 52, 1, 0.28), rgba(179, 35, 0, 0.24))'
                    : 'rgba(34, 14, 8, 0.88)',
                  border: pendingConfirmation.isExternal
                    ? '1px solid rgba(251, 52, 1, 0.56)'
                    : '1px solid rgba(251, 52, 1, 0.32)',
                  color: pendingConfirmation.isExternal ? '#fff1ec' : '#ffddd1',
                  fontSize: 12,
                  fontWeight: 600,
                  letterSpacing: '0.01em',
                  cursor: aiState === 'thinking' ? 'wait' : 'pointer',
                }}
              >
                <span style={{ color: '#34d399', fontWeight: 700 }}>✓</span>
                <span>
                  {pendingConfirmation.isExternal
                    ? `Confirm External Send (${pendingConfirmation.amount ? `${pendingConfirmation.amount} ` : ''}${pendingConfirmation.asset} → ${confirmTargetDisplay})`
                    : `Confirm ${confirmTargetDisplay}`}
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
                  background: 'rgba(24, 12, 6, 0.78)',
                  border: '1px solid rgba(255, 247, 237, 0.16)',
                  color: 'rgba(255, 247, 237, 0.72)',
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                <span>✕ Cancel</span>
              </button>
            </div>
          </div>
        )}

        {/* Inline Passkey Direct Send Card (Prepared by Agent Tool or Offered on Spending Limit Exceeded) */}
        {pendingOwnerSend && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              marginTop: 6,
              padding: '11px 14px',
              borderRadius: 15,
              background: 'rgba(26, 16, 8, 0.88)',
              border: '1px solid rgba(253, 186, 116, 0.44)',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                fontSize: 12,
                color: '#fed7aa',
              }}
            >
              <span style={{ fontWeight: 700 }}>
                {pendingOwnerSend.isBulk
                  ? `Passkey Atomic Bulk Payout Ready (${pendingOwnerSend.recipientCount || pendingOwnerSend.bulkRecipients?.length || 0} Recipients · 1 Sui PTB)`
                  : pendingOwnerSend.mode === 'prepared'
                    ? 'Passkey Direct Send Ready (No Agent Cap)'
                    : 'Exceeds Agent Limit — Send Directly with Passkey?'}
              </span>
              <span
                style={{
                  fontSize: 10.5,
                  fontFamily: 'monospace',
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: pendingOwnerSend.isExternal
                    ? 'rgba(251, 52, 1, 0.16)'
                    : 'rgba(16, 185, 129, 0.16)',
                  color: pendingOwnerSend.isExternal ? '#ffb9a1' : '#a7f3d0',
                }}
              >
                {pendingOwnerSend.amountFormatted ||
                  `${pendingOwnerSend.amount || ''} ${pendingOwnerSend.symbol}`}{' '}
                →{' '}
                {pendingOwnerSend.isBulk
                  ? `${pendingOwnerSend.recipientCount || pendingOwnerSend.bulkRecipients?.length || 0} recipients`
                  : pendingOwnerSend.recipientDomain ||
                    pendingOwnerSend.shortAddress ||
                    pendingOwnerSend.recipientDisplay ||
                    shortAddr(pendingOwnerSend.recipientAddress)}
              </span>
            </div>

            {pendingOwnerSend.isBulk &&
              Array.isArray(pendingOwnerSend.bulkRecipients) &&
              pendingOwnerSend.bulkRecipients.length > 0 && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    maxHeight: 140,
                    overflowY: 'auto',
                    padding: '6px 8px',
                    borderRadius: 10,
                    background: 'rgba(15, 10, 6, 0.65)',
                    border: '1px solid rgba(253, 186, 116, 0.18)',
                    fontSize: 11.5,
                    color: 'rgba(255, 247, 237, 0.86)',
                  }}
                >
                  {pendingOwnerSend.bulkRecipients.slice(0, 15).map((item, idx) => (
                    <div
                      key={`${item.recipientAddress}-${idx}`}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {idx + 1}. {item.recipientDomain || item.recipientDisplay || item.shortAddress}
                        {item.note ? ` (${item.note})` : ''}
                      </span>
                      <span style={{ fontFamily: 'monospace', color: '#fed7aa', flexShrink: 0 }}>
                        {item.amountFormatted}
                      </span>
                    </div>
                  ))}
                  {pendingOwnerSend.bulkRecipients.length > 15 && (
                    <div style={{ fontSize: 10.5, color: 'rgba(255, 247, 237, 0.56)' }}>
                      +{pendingOwnerSend.bulkRecipients.length - 15} more recipients in this atomic PTB
                    </div>
                  )}
                </div>
              )}

            {ownerSendError && (
              <div style={{ fontSize: 11.5, color: '#fda4af', lineHeight: 1.4 }}>
                {ownerSendError}
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              {pendingOwnerSend.mode === 'prepared' ? (
                <button
                  type="button"
                  disabled={ownerSendBusy}
                  onClick={() => void handleAuthorizeChatOwnerSend()}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 7,
                    padding: '7px 15px',
                    borderRadius: 999,
                    background: '#d42b00',
                    border: '1px solid #d42b00',
                    color: '#ffffff',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: ownerSendBusy ? 'wait' : 'pointer',
                  }}
                >
                  {ownerSendBusy
                    ? 'Signing with Passkey & Sending…'
                    : pendingOwnerSend.isBulk
                      ? `✓ Authorize with Passkey & Pay All (${pendingOwnerSend.amountFormatted || pendingOwnerSend.symbol})`
                      : `✓ Authorize with Passkey & Send ${pendingOwnerSend.amountFormatted || pendingOwnerSend.symbol}`}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={ownerSendBusy}
                  onClick={() => void handlePrepareChatOwnerSend()}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 7,
                    padding: '7px 15px',
                    borderRadius: 999,
                    background: '#d42b00',
                    border: '1px solid #d42b00',
                    color: '#ffffff',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: ownerSendBusy ? 'wait' : 'pointer',
                  }}
                >
                  {ownerSendBusy
                    ? 'Preparing Passkey Transaction…'
                    : 'Prepare Passkey Direct Send'}
                </button>
              )}
              {!pendingOwnerSend.isBulk && (
                <button
                  type="button"
                  disabled={ownerSendBusy}
                  onClick={() => void handlePrepareTrustFromOwnerSend()}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 13px',
                    borderRadius: 999,
                    background: 'rgba(16, 185, 129, 0.14)',
                    border: '1px solid rgba(52, 211, 153, 0.36)',
                    color: '#a7f3d0',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: ownerSendBusy ? 'wait' : 'pointer',
                  }}
                >
                  <span>☆ Trust Address (Skip Passkey Next Time)</span>
                </button>
              )}
              <button
                type="button"
                disabled={ownerSendBusy}
                onClick={() => {
                  setPendingOwnerSend(null);
                  setOwnerSendError(null);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 13px',
                  borderRadius: 999,
                  background: 'rgba(24, 12, 6, 0.78)',
                  border: '1px solid rgba(255, 247, 237, 0.16)',
                  color: 'rgba(255, 247, 237, 0.72)',
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                <span>✕ Cancel</span>
              </button>
            </div>
          </div>
        )}

        {/* Inline V8 Trusted Allowlist Card (1-Time Passkey to Add/Remove Cap-Exempt Address) */}
        {pendingTrustedRecipient && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              marginTop: 6,
              padding: '11px 14px',
              borderRadius: 15,
              background: 'rgba(6, 24, 18, 0.9)',
              border: '1px solid rgba(52, 211, 153, 0.42)',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                fontSize: 12,
                color: '#a7f3d0',
              }}
            >
              <span style={{ fontWeight: 700 }}>
                {pendingTrustedRecipient.action === 'remove'
                  ? 'Remove from Trusted Allowlist (Passkey)'
                  : 'Add to Trusted Allowlist — Skip Passkey on Future Sends'}
              </span>
              <span
                style={{
                  fontSize: 10.5,
                  fontFamily: 'monospace',
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: 'rgba(16, 185, 129, 0.18)',
                  color: '#d1fae5',
                }}
              >
                {pendingTrustedRecipient.recipientDomain ||
                  pendingTrustedRecipient.recipientDisplay ||
                  pendingTrustedRecipient.shortAddress}
              </span>
            </div>

            {trustedRecipientError && (
              <div style={{ fontSize: 11.5, color: '#fda4af', lineHeight: 1.4 }}>
                {trustedRecipientError}
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <button
                type="button"
                disabled={trustedRecipientBusy}
                onClick={() => void handleAuthorizeChatTrustedRecipient()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 7,
                  padding: '7px 15px',
                  borderRadius: 999,
                  background: pendingTrustedRecipient.action === 'remove' ? '#be123c' : '#059669',
                  border: `1px solid ${pendingTrustedRecipient.action === 'remove' ? '#e11d48' : '#10b981'}`,
                  color: '#ffffff',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: trustedRecipientBusy ? 'wait' : 'pointer',
                }}
              >
                {trustedRecipientBusy
                  ? 'Signing with Passkey…'
                  : pendingTrustedRecipient.action === 'remove'
                    ? `✓ Authorize with Passkey & Remove`
                    : `✓ Authorize with Passkey & Trust ${pendingTrustedRecipient.shortAddress}`}
              </button>
              <button
                type="button"
                disabled={trustedRecipientBusy}
                onClick={() => {
                  setPendingTrustedRecipient(null);
                  setTrustedRecipientError(null);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 13px',
                  borderRadius: 999,
                  background: 'rgba(10, 20, 16, 0.78)',
                  border: '1px solid rgba(255, 247, 237, 0.16)',
                  color: 'rgba(255, 247, 237, 0.72)',
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                <span>✕ Cancel</span>
              </button>
            </div>
          </div>
        )}

        {/* Inline Passkey Approval Card for Solana PTB Policy / Spend Cap Adjustment */}
        {pendingSolanaPtbPolicy && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              marginTop: 6,
              padding: '11px 14px',
              borderRadius: 15,
              background: 'rgba(18, 12, 34, 0.92)',
              border: '1px solid rgba(167, 139, 250, 0.45)',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                fontSize: 12,
                color: '#ddd6fe',
              }}
            >
              <span style={{ fontWeight: 700 }}>
                {pendingSolanaPtbPolicy.action === 'init'
                  ? 'Initialize Solana PTB Policy & Spend Cap (Passkey Required)'
                  : 'Update Solana PTB Policy & Spend Cap (Passkey Required)'}
              </span>
              <span
                style={{
                  fontSize: 10.5,
                  fontFamily: 'monospace',
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: 'rgba(139, 92, 246, 0.22)',
                  color: '#ede9fe',
                }}
              >
                Cap:{' '}
                {Number.isFinite(Number(pendingSolanaPtbPolicy.maxSpendCap))
                  ? Number(pendingSolanaPtbPolicy.maxSpendCap).toLocaleString('en-US')
                  : pendingSolanaPtbPolicy.maxSpendCap}{' '}
                · {pendingSolanaPtbPolicy.whitelistedPrograms.length} whitelisted
                {pendingSolanaPtbPolicy.paused ? ' · PAUSED' : ''}
              </span>
            </div>

            <div style={{ fontSize: 11, color: 'rgba(237, 233, 254, 0.72)', fontFamily: 'monospace' }}>
              PDA: {pendingSolanaPtbPolicy.policyPda.slice(0, 8)}…{pendingSolanaPtbPolicy.policyPda.slice(-6)} · {pendingSolanaPtbPolicy.cluster}
              {pendingSolanaPtbPolicy.sponsored ? ' · 0 gas sponsored' : ''}
            </div>

            {solanaPtbPolicyError && (
              <div style={{ fontSize: 11.5, color: '#fda4af', lineHeight: 1.4 }}>
                {solanaPtbPolicyError}
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <button
                type="button"
                disabled={solanaPtbPolicyBusy}
                onClick={() => void handleAuthorizeSolanaPtbPolicy()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 7,
                  padding: '7px 15px',
                  borderRadius: 999,
                  background: '#7c3aed',
                  border: '1px solid #8b5cf6',
                  color: '#ffffff',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: solanaPtbPolicyBusy ? 'wait' : 'pointer',
                }}
              >
                {solanaPtbPolicyBusy
                  ? 'Verifying Passkey…'
                  : '✓ Authorize with Passkey'}
              </button>
              <button
                type="button"
                disabled={solanaPtbPolicyBusy}
                onClick={() => {
                  setPendingSolanaPtbPolicy(null);
                  setSolanaPtbPolicyError(null);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 13px',
                  borderRadius: 999,
                  background: 'rgba(18, 12, 34, 0.78)',
                  border: '1px solid rgba(255, 247, 237, 0.16)',
                  color: 'rgba(255, 247, 237, 0.72)',
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                <span>✕ Cancel</span>
              </button>
            </div>
          </div>
        )}

        {/* Inline On-Device BN254 Groth16 Approval Card for Stellar ZK Transfers */}
        {pendingStellarZkIntent && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              marginTop: 6,
              padding: '11px 14px',
              borderRadius: 15,
              background: 'rgba(10, 22, 34, 0.92)',
              border: '1px solid rgba(56, 189, 248, 0.45)',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                fontSize: 12,
                color: '#e0f2fe',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                <StellarLogo size={14} variant="light" />
                <span>
                  Send {pendingStellarZkIntent.amountUi} {pendingStellarZkIntent.symbol} on Stellar (BN254 Groth16)
                </span>
              </span>
              <span
                style={{
                  fontSize: 10.5,
                  fontFamily: 'monospace',
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: 'rgba(56, 189, 248, 0.2)',
                  color: '#bae6fd',
                }}
              >
                0 Gas · {pendingStellarZkIntent.network}
              </span>
            </div>

            <div style={{ fontSize: 11, color: 'rgba(224, 242, 254, 0.76)', fontFamily: 'monospace' }}>
              To: {pendingStellarZkIntent.shortRecipient} · Vault:{' '}
              {pendingStellarZkIntent.vaultContractId.slice(0, 8)}…
              {pendingStellarZkIntent.vaultContractId.slice(-6)}
            </div>

            {stellarZkIntentError && (
              <div style={{ fontSize: 11.5, color: '#fda4af', lineHeight: 1.4 }}>
                {stellarZkIntentError}
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <button
                type="button"
                disabled={stellarZkIntentBusy}
                onClick={() => void handleExecutePendingStellarZkIntent()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 7,
                  padding: '7px 15px',
                  borderRadius: 999,
                  background: '#0284c7',
                  border: '1px solid #38bdf8',
                  color: '#ffffff',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: stellarZkIntentBusy ? 'wait' : 'pointer',
                }}
              >
                {stellarZkIntentBusy ? 'Proving & Sending…' : '✓ Prove & Send (0 Gas)'}
              </button>
              <button
                type="button"
                disabled={stellarZkIntentBusy}
                onClick={() => {
                  setPendingStellarZkIntent(null);
                  setStellarZkIntentError(null);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 13px',
                  borderRadius: 999,
                  background: 'rgba(10, 22, 34, 0.78)',
                  border: '1px solid rgba(255, 247, 237, 0.16)',
                  color: 'rgba(255, 247, 237, 0.72)',
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                <span>✕ Cancel</span>
              </button>
            </div>
          </div>
        )}

        {/* Pending On-Device ZK Proof Authorization Card */}
        {renderPendingZkIntentsBanner()}
      </div>
    );
  }, [
    pendingConfirmation,
    pendingOwnerSend,
    ownerSendBusy,
    ownerSendError,
    handlePrepareChatOwnerSend,
    handleAuthorizeChatOwnerSend,
    handlePrepareTrustFromOwnerSend,
    pendingTrustedRecipient,
    trustedRecipientBusy,
    trustedRecipientError,
    handleAuthorizeChatTrustedRecipient,
    pendingSolanaPtbPolicy,
    solanaPtbPolicyBusy,
    solanaPtbPolicyError,
    handleAuthorizeSolanaPtbPolicy,
    pendingStellarZkIntent,
    stellarZkIntentBusy,
    stellarZkIntentError,
    handleExecutePendingStellarZkIntent,
    aiState,
    pendingZkIntents,
    liveProgressRun,
    isMobile,
    provingIntentId,
    provingStage,
    intentProveError,
    localZkSecretStatus,
    authSession,
    pendingImportBackup,
    pendingImportFileName,
    unlockingRecoveryBackup,
    showRecoveryPasteBox,
    pastedRecoveryCode,
    backupPassphrase,
    backupStatusMsg,
  ]);

  const handleCloseChatSearch = useCallback(() => {
    setChatSearchOpen(false);
    setChatSearchQuery('');
    setChatSearchFilter('all');
    setChatSearchActiveIdx(-1);
    setChatSearchJumpTurnKey(null);
  }, []);

  // Global keyboard shortcuts: Cmd/Ctrl+K and Cmd/Ctrl+F open chat search; Esc closes
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!authSession || isSettingsView) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (editingAgentVoiceModal || deleteAgentModalOpen) return;

      const keyLower = (e.key || '').toLowerCase();
      if ((e.metaKey || e.ctrlKey) && (keyLower === 'k' || keyLower === 'f')) {
        e.preventDefault();
        if (keyLower === 'k' && chatSearchOpen) {
          setChatSearchOpen(false);
          setChatSearchJumpTurnKey(null);
          return;
        }
        setSidebarOpen(true);
        setSidebarPanelMode('chats');
        setChatSearchOpen(true);
        return;
      }

      if (e.key === 'Escape' && chatSearchOpen) {
        e.preventDefault();
        setChatSearchOpen(false);
        setChatSearchJumpTurnKey(null);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authSession, isSettingsView, chatSearchOpen, editingAgentVoiceModal, deleteAgentModalOpen]);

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
            <stop offset="0%" stopColor="#fb3401" stopOpacity="0.38" />
            <stop offset="60%" stopColor="#b32300" stopOpacity="0.14" />
            <stop offset="100%" stopColor="#05060a" stopOpacity="0.0" />
          </linearGradient>
          <linearGradient id="lineGrad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#dc2c00" />
            <stop offset="50%" stopColor="#fb3401" />
            <stop offset="100%" stopColor="#ff8d69" />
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
        <path d={lineD} fill="none" stroke="#fb3401" strokeWidth="2.2" strokeLinecap="round" />
        {pts.map((p, i) => (
          <g key={i}>
            <circle
              cx={p.x}
              cy={p.y}
              r="4"
              fill={p.side === 'SELL' ? '#f43f5e' : p.side === 'BUY' ? '#34d399' : '#ff5c2b'}
              stroke="#05060a"
              strokeWidth="1.5"
            />
          </g>
        ))}
        <text x={padX} y={H - 4} fill="#64748b" fontSize="9">
          {history.length} tunnel state events
        </text>
        <text x={W - padX} y={H - 4} fill="#ff8d69" fontSize="9" textAnchor="end">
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
  const fallbackAgentSui =
    agentPortfolio?.sui?.formattedBalance ||
    (onChainIWallet?.formattedSui ? `${onChainIWallet.formattedSui} SUI` : null) ||
    (walletSuiBalance !== null ? `${walletSuiBalance} SUI` : null) ||
    (serverStatus?.agentFormattedSui ? `${serverStatus.agentFormattedSui} SUI` : null) ||
    '0.00 SUI';

  const isSuiNonDefaultNetwork =
    chainNetworks.sui !== suiServerDefaultNetwork ||
    (suiHoldingsNetworkMeta?.network === chainNetworks.sui &&
      suiHoldingsNetworkMeta.vaultDeployedOnNetwork === false);

  const allProfileBalances = React.useMemo(() => {
    if (isSuiNonDefaultNetwork) {
      const netLabel = formatSuiNetworkLabel(chainNetworks.sui);
      const envUsdcCoinType =
        suiHoldingsNetworkMeta?.usdcCoinType ||
        (chainNetworks.sui === 'mainnet'
          ? '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'
          : '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC');
      const byKey = new Map<string, ReturnType<typeof aggregateProfileBalances>[number]>();
      byKey.set(normalizeCoinTypeKey('0x2::sui::SUI'), {
        symbol: 'SUI',
        name: `Sui Native (${netLabel})`,
        coinType: '0x2::sui::SUI',
        decimals: 9,
        stagedRaw: '0',
        receivingRaw: '0',
        totalRaw: '0',
        numericBalance: 0,
        formattedBalance: '0.00 SUI',
        bagKeyCount: 0,
      });
      byKey.set(normalizeCoinTypeKey(envUsdcCoinType), {
        symbol: 'USDC',
        name: `USD Coin (${netLabel})`,
        coinType: envUsdcCoinType,
        decimals: 6,
        stagedRaw: '0',
        receivingRaw: '0',
        totalRaw: '0',
        numericBalance: 0,
        formattedBalance: '0.00 USDC',
        bagKeyCount: 0,
      });
      for (const h of sumVaultHoldingsByCoinType(profileHoldings)) {
        const k = normalizeCoinTypeKey(h.coinType);
        if (!k) continue;
        byKey.set(k, h);
      }
      return Array.from(byKey.values());
    }
    return aggregateProfileBalances({
      agentPortfolio,
      onChainIWallet,
      profileHoldings,
      activeAgentSui: fallbackAgentSui,
    });
  }, [
    agentPortfolio,
    chainNetworks.sui,
    fallbackAgentSui,
    isSuiNonDefaultNetwork,
    onChainIWallet,
    profileHoldings,
    suiHoldingsNetworkMeta?.usdcCoinType,
  ]);

  const liveTokenUsdPrices = useLiveTokenUsdPrices(Boolean(authSession));

  const portfolioSummary = React.useMemo(() => {
    const suiNetLabel = formatSuiNetworkLabel(chainNetworks.sui);
    const solClusterLabel = formatSolanaClusterLabel(chainNetworks.solana);
    const assets: PortfolioAssetRowClient[] = [];
    let suiTotalUsd = 0;
    let solanaTotalUsd = 0;

    for (const h of allProfileBalances) {
      const sym = String(h.symbol || '').toUpperCase();
      const balNum = Number(h.numericBalance || 0);
      const price = liveTokenUsdPrices[sym] ?? null;
      const usdValue = price !== null ? Number((balNum * price).toFixed(2)) : null;
      if (usdValue !== null && usdValue > 0) suiTotalUsd += usdValue;
      assets.push({
        id: `sui:${h.coinType}`,
        chain: 'sui',
        networkLabel: `Sui ${suiNetLabel}`,
        symbol: sym || 'TOKEN',
        name: h.name || sym || 'Sui Asset',
        balanceNum: balNum,
        formattedBalance: h.formattedBalance,
        usdPrice: price,
        usdValue,
      });
    }

    for (const tok of solanaVault.tokens) {
      const sym = String(tok.symbol || '').toUpperCase();
      const balNum = Number(tok.amount || 0);
      const price = liveTokenUsdPrices[sym] ?? null;
      const usdValue =
        typeof tok.valueUsd === 'number' && Number.isFinite(tok.valueUsd)
          ? Number(tok.valueUsd.toFixed(2))
          : price !== null
            ? Number((balNum * price).toFixed(2))
            : null;
      if (usdValue !== null && usdValue > 0) solanaTotalUsd += usdValue;
      assets.push({
        id: `solana:${tok.mint}`,
        chain: 'solana',
        networkLabel: `Solana ${solClusterLabel}`,
        symbol: sym || 'SPL',
        name: tok.name || sym || 'Solana Asset',
        balanceNum: balNum,
        formattedBalance: tok.formattedBalance,
        usdPrice: price,
        usdValue,
      });
    }

    const totalUsd = Number((suiTotalUsd + solanaTotalUsd).toFixed(2));
    return {
      assets,
      suiTotalUsd: Number(suiTotalUsd.toFixed(2)),
      solanaTotalUsd: Number(solanaTotalUsd.toFixed(2)),
      totalUsd,
      totalBalanceLabel: formatUsdBalance(totalUsd),
    };
  }, [
    allProfileBalances,
    chainNetworks.sui,
    chainNetworks.solana,
    liveTokenUsdPrices,
    solanaVault.tokens,
  ]);

  const activeAgentSui =
    allProfileBalances.find((b) => b.symbol === 'SUI')?.formattedBalance || fallbackAgentSui;

  const renderPendingZkIntentsBanner = (compact = false) => {
    if (pendingZkIntents.length === 0) return null;
    const compactLayout = compact || isMobile;
    const isActivelyProving = Boolean(provingIntentId);
    const allAttempted = pendingZkIntents.every((item) =>
      attemptedAutoProveIdsRef.current.has(item.intentId)
    );
    const needsLocalKey =
      !isActivelyProving &&
      allAttempted &&
      !localZkSecretStatus.hasLocalSecret &&
      authSession?.custodyMode !== 'agent-seal';

    // Seamless background progress pill (suppress duplicate in main chat when liveProgressRun card is already visible)
    if (!needsLocalKey && !intentProveError) {
      const activeIntent = pendingZkIntents[0];
      const isAtomicBundle = activeIntent.action === 'atomic_ptb_bundle';
      const bundleLegs = Array.isArray(activeIntent.legsSummary)
        ? activeIntent.legsSummary
        : Array.isArray(activeIntent.actionPayload?.legsSummary)
          ? (activeIntent.actionPayload.legsSummary as string[])
          : [];
      const isNewerChatRunning = Boolean(
        liveProgressRun?.steps?.some((s) => s.runId.startsWith('chat-'))
      );
      if (!compact && Boolean(liveProgressRun) && !isNewerChatRunning && !(isAtomicBundle && bundleLegs.length > 0)) {
        return null;
      }
      const activeUi = describePendingZkIntentUi(activeIntent);
      const headingLabel = isNewerChatRunning
        ? pendingZkIntents.length > 1
          ? `Previous transaction settling on-chain (1 of ${pendingZkIntents.length})…`
          : 'Previous transaction still settling on-chain…'
        : provingStage === 'submitting'
          ? activeUi.submittingLabel
          : activeUi.bannerLabel;
      const isDark = studioTheme.isDark;
      return (
        <div
          className="iwallet-zk-banner"
          style={{
            width: '100%',
            maxWidth: compact ? '100%' : 560,
            boxSizing: 'border-box',
            marginTop: 8,
            background: isDark ? 'rgba(16, 185, 129, 0.1)' : '#f0fdf4',
            border: isDark ? '1px solid rgba(52, 211, 153, 0.34)' : '1px solid #bbf7d0',
            borderRadius: 14,
            padding: compactLayout ? '9px 12px' : '10px 14px',
            display: 'flex',
            flexDirection: isAtomicBundle && bundleLegs.length > 0 ? 'column' : 'row',
            alignItems: isAtomicBundle && bundleLegs.length > 0 ? 'stretch' : 'center',
            justifyContent: 'space-between',
            gap: isAtomicBundle && bundleLegs.length > 0 ? 6 : 10,
            flexWrap: 'wrap',
            fontSize: 12,
            color: isDark ? '#a7f3d0' : '#166534',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 600 }}>
              {headingLabel}
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 11, color: isDark ? 'rgba(167, 243, 208, 0.76)' : '#15803d' }}>
                {pendingZkIntents.length > 1
                  ? `${pendingZkIntents.length} queued`
                  : isAtomicBundle
                    ? 'All in one go'
                    : 'Just a moment'}
              </span>
              {provingStage === 'submitting' && (
                <button
                  type="button"
                  onClick={() => {
                    zkSubmitAbortRef.current?.abort(new Error('ZK_SUBMIT_CANCELLED'));
                  }}
                  style={{
                    background: 'transparent',
                    border: `1px solid ${isDark ? 'rgba(167, 243, 208, 0.28)' : '#86efac'}`,
                    color: isDark ? '#a7f3d0' : '#166534',
                    borderRadius: 999,
                    padding: '2px 8px',
                    fontSize: 10.5,
                    fontWeight: 550,
                    cursor: 'pointer',
                  }}
                >
                  Dismiss
                </button>
              )}
            </div>
          </div>
          {isAtomicBundle && bundleLegs.length > 0 && (
            <ul
              style={{
                margin: 0,
                paddingLeft: 18,
                fontSize: 11.5,
                lineHeight: 1.45,
                color: isDark ? 'rgba(209, 250, 229, 0.9)' : '#14532d',
              }}
            >
              {bundleLegs.map((legText, idx) => (
                <li key={idx}>{legText}</li>
              ))}
            </ul>
          )}
        </div>
      );
    }

    const headerBadgeLabel = needsLocalKey
      ? `🔑 DEVICE KEY NEEDED (${pendingZkIntents.length})`
      : `⚠️ NEEDS ANOTHER TRY (${pendingZkIntents.length})`;

    const focusRecoveryControl = () => {
      setShowRecoveryPasteBox(true);
      requestAnimationFrame(() => {
        recoveryPassInputRef.current?.focus();
        recoveryPassInputRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
    };

    return (
      <div
        className="iwallet-zk-banner"
        style={{
          width: '100%',
          maxWidth: compact ? '100%' : 560,
          boxSizing: 'border-box',
          marginTop: 8,
          background:
            'linear-gradient(180deg, rgba(24, 15, 4, 0.94) 0%, rgba(12, 6, 2, 0.98) 100%)',
          border: needsLocalKey
            ? '1px solid rgba(251, 191, 36, 0.45)'
            : '1px solid rgba(244, 63, 94, 0.45)',
          borderRadius: 18,
          padding: compactLayout ? '12px 13px' : '14px 16px',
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
              background: needsLocalKey
                ? 'rgba(245, 158, 11, 0.16)'
                : 'rgba(244, 63, 94, 0.16)',
              border: needsLocalKey
                ? '1px solid rgba(251, 191, 36, 0.45)'
                : '1px solid rgba(244, 63, 94, 0.45)',
              color: needsLocalKey ? '#fcd34d' : '#fda4af',
            }}
          >
            {headerBadgeLabel}
          </span>
        </div>

        {intentProveError && (
          <div
            style={{
              fontSize: 11.5,
              lineHeight: 1.45,
              color: '#fda4af',
              background: 'rgba(244, 63, 94, 0.12)',
              border: '1px solid rgba(244, 63, 94, 0.35)',
              borderRadius: 10,
              padding: '7px 10px',
              overflowWrap: 'anywhere',
            }}
          >
            {intentProveError}
          </div>
        )}

        {needsLocalKey && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 9,
              background: 'rgba(16, 185, 129, 0.08)',
              border: '1px solid rgba(52, 211, 153, 0.28)',
              borderRadius: 12,
              padding: compactLayout ? '10px 11px' : '10px 12px',
              fontSize: 11.5,
              lineHeight: 1.45,
              color: '#a7f3d0',
            }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <span>
                {pendingImportBackup
                  ? `Legacy encrypted key loaded${pendingImportFileName ? ` (${pendingImportFileName})` : ''}. Enter its password below to unlock and execute.`
                  : 'This device needs your ZK key first. Export your ZK secret from Settings → Security on your original device and import it here (no password needed) — or open Settings to reset your key with your Passkey.'}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minHeight: 34,
                    background: 'rgba(16, 185, 129, 0.22)',
                    border: '1px solid rgba(52, 211, 153, 0.45)',
                    color: '#6ee7b7',
                    borderRadius: 8,
                    padding: '5px 10px',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: unlockingRecoveryBackup ? 'wait' : 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Import Key File
                  <input
                    type="file"
                    accept=".json,application/json,text/plain,*/*"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        void handleImportZkBackup(file, {
                          autoExecutePending: true,
                          focusTarget: 'banner',
                        });
                      }
                      e.target.value = '';
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setShowRecoveryPasteBox((v) => !v);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minHeight: 34,
                    background: 'rgba(251, 52, 1, 0.16)',
                    border: '1px solid rgba(251, 52, 1, 0.44)',
                    color: '#ff8d69',
                    borderRadius: 8,
                    padding: '5px 10px',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {showRecoveryPasteBox ? 'Hide Paste' : 'Paste Secret'}
                </button>
                <button
                  type="button"
                  onClick={() => openSettings('security', true)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minHeight: 34,
                    background: 'rgba(255, 148, 41, 0.14)',
                    border: '1px solid rgba(253, 186, 116, 0.36)',
                    color: '#fed7aa',
                    borderRadius: 8,
                    padding: '5px 10px',
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Reset / Settings
                </button>
              </div>
            </div>

            {(showRecoveryPasteBox || Boolean(pendingImportBackup)) && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                {!pendingImportBackup && (
                  <textarea
                    rows={2}
                    value={pastedRecoveryCode}
                    onChange={(e) => setPastedRecoveryCode(e.target.value)}
                    placeholder="Paste iwallet-secret-v1:... or .iwallet-key.json contents"
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      background: 'rgba(0, 0, 0, 0.42)',
                      border: '1px solid rgba(255, 255, 255, 0.2)',
                      borderRadius: 8,
                      padding: '7px 10px',
                      color: '#fff7ed',
                      fontSize: 12,
                      fontFamily: 'monospace',
                      resize: 'vertical',
                    }}
                  />
                )}
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  {pendingImportBackup && (
                    <input
                      ref={recoveryPassInputRef}
                      type="password"
                      value={backupPassphrase}
                      onChange={(e) => setBackupPassphrase(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleUnlockPendingOrPastedBackup(undefined, {
                            autoExecutePending: true,
                            focusTarget: 'banner',
                          });
                        }
                      }}
                      placeholder="Legacy backup password"
                      style={{
                        flex: compactLayout ? '1 1 100%' : '1 1 140px',
                        minWidth: 0,
                        width: '100%',
                        boxSizing: 'border-box',
                        background: 'rgba(0, 0, 0, 0.42)',
                        border: '1px solid rgba(255, 255, 255, 0.2)',
                        borderRadius: 8,
                        padding: compactLayout ? '8px 10px' : '6px 9px',
                        color: '#fff7ed',
                        fontSize: 12,
                        outline: 'none',
                      }}
                    />
                  )}
                  <button
                    type="button"
                    disabled={unlockingRecoveryBackup}
                    onClick={() =>
                      void handleUnlockPendingOrPastedBackup(undefined, {
                        autoExecutePending: true,
                        focusTarget: 'banner',
                      })
                    }
                    style={{
                      flex: compactLayout ? '1 1 auto' : '0 0 auto',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      minHeight: compactLayout ? 36 : 32,
                      background: 'rgba(16, 185, 129, 0.28)',
                      border: '1px solid rgba(52, 211, 153, 0.55)',
                      color: '#6ee7b7',
                      borderRadius: 8,
                      padding: '6px 12px',
                      fontSize: 11.5,
                      fontWeight: 700,
                      cursor: unlockingRecoveryBackup ? 'wait' : 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {unlockingRecoveryBackup
                      ? 'Importing…'
                      : pendingImportBackup
                        ? '🔓 Decrypt & Execute'
                        : '🔓 Import & Execute'}
                  </button>
                  {pendingImportBackup && (
                    <button
                      type="button"
                      onClick={() => {
                        setPendingImportBackup(null);
                        setPendingImportFileName(null);
                      }}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: 'rgba(255,247,237,0.65)',
                        fontSize: 11,
                        padding: '6px 8px',
                        cursor: 'pointer',
                      }}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            )}

            {backupStatusMsg && (
              <div
                style={{
                  fontSize: 11,
                  lineHeight: 1.4,
                  color: backupStatusMsg.startsWith('✓') ? '#6ee7b7' : '#fda4af',
                  overflowWrap: 'anywhere',
                }}
              >
                {backupStatusMsg}
              </div>
            )}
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
                padding: compactLayout ? '11px 12px' : '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  flexDirection: compactLayout ? 'column' : 'row',
                  justifyContent: 'space-between',
                  alignItems: compactLayout ? 'flex-start' : 'center',
                  flexWrap: 'wrap',
                  gap: compactLayout ? 3 : 8,
                }}
              >
                <span
                  style={{
                    fontSize: compactLayout ? 13 : 12.5,
                    fontWeight: 700,
                    lineHeight: 1.35,
                    color: '#fff7ed',
                    minWidth: 0,
                    overflowWrap: 'anywhere',
                  }}
                >
                  {describePendingZkIntentUi(intent).cardTitle}
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    fontFamily: 'monospace',
                    color: '#94a3b8',
                    minWidth: 0,
                    overflowWrap: 'anywhere',
                  }}
                >
                  Agent: {intent.agentName}
                </span>
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  lineHeight: 1.45,
                  color: 'rgba(255, 247, 237, 0.78)',
                  overflowWrap: 'anywhere',
                }}
              >
                {intent.action === 'atomic_ptb_bundle' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontWeight: 600, color: '#fde68a' }}>
                      Multi-step request ({(intent.legsSummary || []).length || 2} steps)
                    </span>
                    {Array.isArray(intent.legsSummary) && intent.legsSummary.length > 0 && (
                      <ul style={{ margin: 0, paddingLeft: 16 }}>
                        {intent.legsSummary.map((legText, idx) => (
                          <li key={idx}>{legText}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : intent.action === 'deepbook_swap' && intent.actionPayload?.toAsset
                  ? `DeepBook Swap: ${intent.actionPayload.amount ?? intent.amountHuman} ${intent.actionPayload.fromAsset || intent.asset} → ${intent.actionPayload.toAsset}${intent.actionPayload.poolKey ? ` (${intent.actionPayload.poolKey})` : ''}`
                  : intent.action === 'deepbook_limit_order' && intent.actionPayload?.poolKey
                    ? `DeepBook Limit ${String(intent.actionPayload.side || 'BUY').toUpperCase()}: ${intent.actionPayload.quantity ?? ''} @ ${intent.actionPayload.price ?? ''} (${intent.actionPayload.poolKey})`
                    : `To: ${
                        intent.suinsRecipient
                          ? `@${intent.suinsRecipient.split('.')[0] || intent.suinsRecipient} (${intent.suinsRecipient})`
                          : shortAddr(intent.recipient) || intent.recipient
                      }`}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 2 }}>
                {needsLocalKey ? (
                  <button
                    type="button"
                    disabled={Boolean(provingIntentId)}
                    onClick={focusRecoveryControl}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                      minHeight: 36,
                      padding: '6px 13px',
                      borderRadius: 999,
                      background: 'rgba(255, 247, 237, 0.05)',
                      border: '1px solid rgba(52, 211, 153, 0.3)',
                      color: 'rgba(167, 243, 208, 0.88)',
                      fontSize: 11.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    <span>🔒 Unlock Key Above to Send</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(provingIntentId)}
                    onClick={() => {
                      attemptedAutoProveIdsRef.current.delete(intent.intentId);
                      void handleApproveAndProveIntent(intent);
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 7,
                      minHeight: 36,
                      padding: '6px 14px',
                      borderRadius: 999,
                      background: isProving
                        ? 'rgba(42, 22, 12, 0.84)'
                        : 'rgba(28, 14, 7, 0.78)',
                      border: '1px solid rgba(255, 247, 237, 0.22)',
                      color: '#fed7aa',
                      fontSize: 12,
                      fontWeight: 500,
                      cursor: provingIntentId ? 'wait' : 'pointer',
                    }}
                  >
                    <span style={{ color: '#34d399', fontWeight: 700 }}>↻</span>
                    <span>
                      {isProving
                        ? provingStage === 'submitting'
                          ? 'Finishing up…'
                          : 'Getting ready…'
                        : 'Try again'}
                    </span>
                  </button>
                )}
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
                    justifyContent: 'center',
                    gap: 6,
                    minHeight: 36,
                    padding: '6px 13px',
                    borderRadius: 999,
                    background: 'rgba(24, 12, 6, 0.72)',
                    border: '1px solid rgba(255, 247, 237, 0.16)',
                    color: 'rgba(255, 247, 237, 0.72)',
                    fontSize: 12,
                    fontWeight: 500,
                    cursor: 'pointer',
                  }}
                >
                  <span>✕ Dismiss</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  if (!authChecked || !authSession) {
    return <ThemeBootScreen variant={isSettingsView ? 'settings' : 'studio'} />;
  }

  const isChatEnvironmentActive = Boolean(
    studioView === 'chat' ||
      messages.length > 0 ||
      liveTranscript.trim() ||
      liveOutputText.trim() ||
      aiState !== 'idle' ||
      isLiveActive ||
      isStandbyWake ||
      pendingConfirmation ||
      pendingOwnerSend ||
      pendingZkIntents.length > 0
  );

  const showKimiHero = Boolean(
    !isSettingsView &&
      !isHydratingThread &&
      !loadingArchiveWindow &&
      stageDisplayMessages.length === 0 &&
      !liveTranscript.trim() &&
      !liveOutputText.trim() &&
      aiState === 'idle' &&
      !isLiveActive &&
      !isStartingMic &&
      !pendingConfirmation &&
      !pendingOwnerSend &&
      !pendingTrustedRecipient &&
      !pendingSolanaPtbPolicy &&
      !pendingStellarZkIntent &&
      pendingZkIntents.length === 0
  );

  return (
    <div
      style={{
        minHeight: '100dvh',
        height: '100dvh',
        width: '100%',
        maxWidth: '100%',
        ...getTelegramWallpaperStyle(studioTheme.isDark, chatWallpaperEnabled),
        boxShadow: 'none',
        color: studioTheme.textPrimary,
        display: 'flex',
        flexDirection: 'row',
        position: 'relative',
        overflow: 'hidden',
        overscrollBehavior: 'none',
        transition: 'background-color 0.22s ease, color 0.22s ease',
      }}
    >
      {/* Subtle film-grain backdrop in dark mode only when Chat Wallpaper is turned off */}
      {studioTheme.isDark && !chatWallpaperEnabled && (
        <FrostedGrainBackdrop active={isChatEnvironmentActive || isSettingsView} />
      )}

      {/* Telegram-Modeled Persistent Left Panel (Chat List + ≡ Menu + In-Sidebar Settings Drawer) */}
      {authSession && (!isSettingsView || !isCompactSettings) && (
        <ConversationSidebar
          isOpen={sidebarOpen}
          isMobile={isMobile}
          mobileSwipeProgress={
            isMobile && mobileSwipeDragPx !== null && typeof window !== 'undefined'
              ? Math.max(0, Math.min(1, mobileSwipeDragPx / Math.max(1, window.innerWidth)))
              : null
          }
          themeMode={themeMode}
          themePreference={themePreference}
          conversations={conversations}
          activeConversationId={activeConversationId}
          agentDisplayName={
            authSession.agentCallName ||
            (authSession.iwalletSuinsName
              ? authSession.iwalletSuinsName.split('.')[0] || 'iWallet AI'
              : 'iWallet AI')
          }
          userDisplayName={
            authSession.googleName ||
            (authSession.iwalletSuinsName
              ? authSession.iwalletSuinsName.split('.')[0]
              : authSession.gmail?.split('@')[0]) ||
            'Account'
          }
          userHandle={
            authSession.iwalletSuinsName ||
            (authSession.gmail ? authSession.gmail.split('@')[0] : undefined)
          }
          userEmail={authSession.gmail}
          userAvatarUrl={authSession.googlePicture || null}
          totalBalanceLabel={portfolioSummary.totalBalanceLabel}
          totalBalanceLoading={profileHoldingsLoading && allProfileBalances.length === 0}
          panelMode={sidebarPanelMode}
          onPanelModeChange={(nextMode) => {
            setSidebarPanelMode(nextMode);
            if (nextMode === 'chats' && isSettingsView) {
              navigateView('hub');
            }
          }}
          activeSettingsTab={settingsTab}
          isSettingsDetailOpen={isSettingsView}
          voiceSubtitle={`${voicePersona.voiceName} · ${voicePersona.gender}`}
          showSecurityKeyNeeded={Boolean(
            localZkSecretStatus.checked &&
              !localZkSecretStatus.hasLocalSecret &&
              authSession.custodyMode !== 'agent-seal'
          )}
          chatWallpaperEnabled={chatWallpaperEnabled}
          liveWireEnabled={marketTickerEnabled}
          onToggleNightMode={() => {
            setThemePreference(themePreference === 'dark' ? 'system' : 'dark');
          }}
          onToggleChatWallpaper={() => {
            setChatWallpaperEnabled((prev) => {
              const next = !prev;
              saveChatWallpaperEnabled(next);
              return next;
            });
          }}
          onToggleLiveWire={() => {
            void handleToggleMarketPref('marketTickerEnabled', !marketTickerEnabled);
          }}
          onOpenBeneficiaries={() => {
            openSettings('vault', true);
            setVaultChainTab('sui');
            window.setTimeout(() => {
              document
                .getElementById('iw-beneficiaries-section')
                ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }, 120);
          }}
          onBackFromSettings={() => {
            setSidebarPanelMode('chats');
            if (isSettingsView) {
              navigateView('hub');
            }
          }}
          onLogout={handleLogout}
          onSelect={(convId) => {
            if (isSettingsView) navigateView('chat');
            setSidebarPanelMode('chats');
            handleSelectConversation(convId);
          }}
          onCreateNew={() => {
            if (isSettingsView) navigateView('hub');
            setSidebarPanelMode('chats');
            handleCreateNewConversation();
          }}
          onOpenSearch={() => {
            if (isSettingsView) navigateView('chat');
            handleOpenChatSearch();
          }}
          inlineSearch={{
            isOpen: chatSearchOpen,
            query: chatSearchQuery,
            filter: chatSearchFilter,
            results: chatSearchResults,
            counts: mergedChatSearchCounts,
            activeIndex: chatSearchActiveIdx,
            isSearchingServer: serverSearchLoading,
            serverIndexedReady: serverSearchReady,
            loadingArchiveWindow,
            viewingHistoricalWindow: Boolean(historicalWindowMessages),
            onOpen: () => {
              if (isSettingsView) navigateView('chat');
              handleOpenChatSearch();
            },
            onClose: handleCloseChatSearch,
            onQueryChange: (nextQ) => {
              setChatSearchQuery(nextQ);
              setChatSearchActiveIdx(-1);
            },
            onFilterChange: (nextF) => {
              setChatSearchFilter(nextF);
              setChatSearchActiveIdx(-1);
            },
            onSelectResult: (idx) => {
              void jumpToSearchResultAt(idx);
            },
            onPrefetchResult: handlePrefetchArchiveHit,
            onStepResult: handleStepSearchResult,
            onReturnToLatest: () => {
              setHistoricalWindowMessages(null);
              setChatSearchJumpTurnKey(null);
            },
          }}
          onRename={handleRenameConversation}
          onTogglePin={handleTogglePinConversation}
          onDelete={handleDeleteConversation}
          onOpenPortfolio={() => setPortfolioModalOpen(true)}
          onOpenDeposit={() => {
            setOnboardingInitialStep('deposit');
            setOnboardingFlowOpen(true);
          }}
          onOpenLiveWireWatchers={() => {
            if (isSettingsView) navigateView('chat');
            setLiveWireWatcherFocus({ kind: 'watchers_hub' });
          }}
          onOpenBets={() => {
            setSidebarPanelMode('chats');
            navigateView('chat');
            void sendVoiceOrChatPrompt(
              'Show top quantitatively graded on-chain prediction markets with risk, chances, and Kelly sizing'
            );
          }}
          onOpenPerps={() => {
            setSidebarPanelMode('chats');
            navigateView('chat');
            void sendVoiceOrChatPrompt(
              'Show live Sui and Solana perpetual markets, funding rates, and RiskGuard leverage tiers'
            );
          }}
          onOpenSettings={(tab) => openSettings(tab || 'profile', true)}
          onClose={() => setSidebarOpen(false)}
        />
      )}

      {/* Main Studio Column (Desktop Split OR Mobile Pushed Detail Layer sliding from right like Telegram) */}
      <div
        onTouchStart={(e) => {
          if (!isMobile || isSettingsView || sidebarOpen) return;
          const touch = e.touches[0];
          if (!touch || touch.clientX > 36) return;
          mobileSwipeStateRef.current = {
            active: true,
            locked: false,
            startX: touch.clientX,
            startY: touch.clientY,
            startTime: Date.now(),
            lastDx: 0,
          };
        }}
        onTouchMove={(e) => {
          const st = mobileSwipeStateRef.current;
          if (!st.active) return;
          const touch = e.touches[0];
          if (!touch) return;
          const dx = touch.clientX - st.startX;
          const dy = touch.clientY - st.startY;
          if (!st.locked) {
            if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 10) {
              st.active = false;
              setMobileSwipeDragPx(null);
              return;
            }
            if (dx > 8) {
              st.locked = true;
            } else {
              return;
            }
          }
          const clamped = Math.max(0, dx);
          st.lastDx = clamped;
          setMobileSwipeDragPx(clamped);
        }}
        onTouchEnd={() => {
          const st = mobileSwipeStateRef.current;
          if (!st.active) return;
          st.active = false;
          const elapsed = Math.max(1, Date.now() - st.startTime);
          const velocity = st.lastDx / elapsed;
          const threshold =
            typeof window !== 'undefined' ? Math.min(100, window.innerWidth * 0.28) : 90;
          if (st.locked && (st.lastDx > threshold || (st.lastDx > 42 && velocity > 0.35))) {
            setSidebarOpen(true);
          }
          setMobileSwipeDragPx(null);
        }}
        onTouchCancel={() => {
          mobileSwipeStateRef.current.active = false;
          setMobileSwipeDragPx(null);
        }}
        style={{
          ...(isMobile && !isSettingsView
            ? {
                position: 'absolute' as const,
                inset: 0,
                width: '100%',
                height: '100%',
                ...getTelegramWallpaperStyle(studioTheme.isDark, chatWallpaperEnabled),
                transform:
                  mobileSwipeDragPx !== null
                    ? `translate3d(${mobileSwipeDragPx}px, 0, 0)`
                    : sidebarOpen
                      ? 'translate3d(100%, 0, 0)'
                      : 'translate3d(0, 0, 0)',
                transition:
                  mobileSwipeDragPx !== null
                    ? 'none'
                    : 'transform 300ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 260ms ease',
                pointerEvents: sidebarOpen && mobileSwipeDragPx === null ? ('none' as const) : ('auto' as const),
                boxShadow:
                  !sidebarOpen || mobileSwipeDragPx !== null
                    ? studioTheme.isDark
                      ? '-12px 0 34px rgba(0, 0, 0, 0.55)'
                      : '-12px 0 30px rgba(15, 23, 42, 0.16)'
                    : 'none',
                zIndex: 20,
                willChange: 'transform',
              }
            : {
                flex: 1,
                width: '100%',
                maxWidth: '100%',
                minWidth: 0,
                height: isSettingsView && !isCompactSettings ? 'calc(100% - 24px)' : '100%',
                margin: isSettingsView && !isCompactSettings ? '12px 12px 12px 12px' : 0,
                borderRadius: isSettingsView && !isCompactSettings ? 22 : 0,
                background: isSettingsView
                  ? isCompactSettings
                    ? studioTheme.canvasBg
                    : studioTheme.tgGlassBgStrong
                  : 'transparent',
                backdropFilter:
                  isSettingsView && !isCompactSettings ? 'blur(24px) saturate(165%)' : undefined,
                WebkitBackdropFilter:
                  isSettingsView && !isCompactSettings ? 'blur(24px) saturate(165%)' : undefined,
                border:
                  isSettingsView && !isCompactSettings
                    ? `1px solid ${studioTheme.tgGlassBorder}`
                    : 'none',
                boxShadow: isSettingsView && !isCompactSettings ? studioTheme.tgGlassShadow : 'none',
                position: 'relative' as const,
                zIndex: isMobile && isSettingsView ? 25 : 2,
              }),
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          overflow: 'hidden',
          overscrollBehavior: 'none',
          boxSizing: 'border-box',
        }}
      >
      {/* FLOATING LIQUID-GLASS PILL CHAT HEADER (or Docked Settings Top Bar inside Settings Card) */}
      <header
        className={isSettingsView ? 'luma-header' : 'iw-floating-pill-header'}
        style={
          isSettingsView
            ? {
                position: 'relative',
                width: '100%',
                maxWidth: '100%',
                margin: '0 auto',
                height: isMobile ? undefined : 56,
                minHeight: 56,
                padding: isMobile ? '8px 12px' : '0 20px',
                boxSizing: 'border-box',
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
                zIndex: 40,
                flexShrink: 0,
                background: 'transparent',
                borderBottom: `1px solid ${studioTheme.tgHeaderBorder}`,
              }
            : {
                position: 'absolute',
                top: isMobile ? 'calc(10px + env(safe-area-inset-top, 0px))' : 12,
                left: '50%',
                transform: 'translateX(-50%)',
                width: isMobile ? 'calc(100% - 20px)' : 'calc(100% - 36px)',
                maxWidth: 740,
                height: 52,
                minHeight: 52,
                padding: isMobile ? '0 8px 0 10px' : '0 10px 0 18px',
                borderRadius: 999,
                boxSizing: 'border-box',
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
                zIndex: 42,
              }
        }
      >
        {!isSettingsView && (
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: 999,
              background: studioTheme.tgGlassBg,
              backdropFilter: 'blur(24px) saturate(165%)',
              WebkitBackdropFilter: 'blur(24px) saturate(165%)',
              border: `1px solid ${studioTheme.tgGlassBorder}`,
              boxShadow: studioTheme.tgGlassShadow,
              pointerEvents: 'none',
              zIndex: 0,
              transition: 'background-color 0.2s ease, border-color 0.2s ease',
            }}
          />
        )}
        <div
          ref={headerRowRef}
          style={{
            position: 'relative',
            zIndex: 1,
            width: '100%',
            maxWidth: '100%',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: isMobile ? 6 : 12,
            minWidth: 0,
          }}
        >
        {/* Left: Telegram Chat Identity (Avatar + Title + Live Status) OR Settings Back Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: isSettingsView ? 10 : 10,
            minWidth: 0,
            flex: '1 1 auto',
          }}
        >
          {authSession && !isSettingsView && (!sidebarOpen || isMobile) && (
            <div ref={headerLeftBtnsRef} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => setSidebarOpen(isMobile ? true : !sidebarOpen)}
                aria-label={isMobile ? 'Back to chats' : sidebarOpen ? 'Hide chat list' : 'Show chat list'}
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: '50%',
                  background: 'transparent',
                  border: 'none',
                  color: isMobile ? studioTheme.textPrimary : studioTheme.textSecondary,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                {isMobile ? (
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="19" y1="12" x2="5" y2="12" />
                    <polyline points="12 19 5 12 12 5" />
                  </svg>
                ) : (
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="4" y1="6.5" x2="20" y2="6.5" />
                    <line x1="4" y1="12" x2="20" y2="12" />
                    <line x1="4" y1="17.5" x2="20" y2="17.5" />
                  </svg>
                )}
              </button>
            </div>
          )}

          {authSession && !isSettingsView && (() => {
            const agentLabel =
              authSession.agentCallName ||
              (authSession.iwalletSuinsName
                ? authSession.iwalletSuinsName.split('.')[0] || 'iWallet AI'
                : 'iWallet AI');
            const isFreshBlank = showKimiHero;
            const liveStatusText =
              aiState === 'thinking'
                ? 'thinking…'
                : aiState === 'speaking'
                  ? 'speaking…'
                  : aiState === 'listening' || isLiveActive
                    ? 'listening live…'
                    : isHydratingThread
                      ? 'syncing…'
                      : null;
            const isStatusAccent = aiState !== 'idle' || isLiveActive;

            return (
              <div
                ref={headerTitleRef}
                className="iw-header-title-slot"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 11,
                  minWidth: 0,
                  flex: '1 1 auto',
                  overflow: 'hidden',
                }}
              >
                {/* Brand Mark on Fresh New Chat (no person-style monogram avatars on threads) */}
                {isFreshBlank && (
                  <div
                    aria-hidden="true"
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 10,
                      background: studioTheme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(251, 52, 1, 0.08)',
                      border: `1px solid ${studioTheme.tgHeaderBorder}`,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <IWalletLogo variant="mark" size={17} title="iWallet" />
                  </div>
                )}

                {/* 2-line Header Title + Thread Metadata */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: 1 }}>
                  {headerRenamingTitle ? (
                    <input
                      type="text"
                      autoFocus
                      value={headerRenameDraft}
                      onChange={(e) => setHeaderRenameDraft(e.target.value)}
                      onBlur={() => {
                        if (headerRenameDraft.trim()) {
                          handleRenameConversation(activeConversationId, headerRenameDraft);
                        }
                        setHeaderRenamingTitle(false);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (headerRenameDraft.trim()) {
                            handleRenameConversation(activeConversationId, headerRenameDraft);
                          }
                          setHeaderRenamingTitle(false);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setHeaderRenamingTitle(false);
                        }
                      }}
                      maxLength={60}
                      aria-label="Rename active conversation"
                      style={{
                        width: '100%',
                        maxWidth: 300,
                        padding: '3px 8px',
                        borderRadius: 8,
                        background: studioTheme.tgSearchBg,
                        border: `1.5px solid ${studioTheme.tgAccent}`,
                        color: studioTheme.textPrimary,
                        fontSize: 14.5,
                        fontWeight: 620,
                        outline: 'none',
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        if (isFreshBlank) return;
                        setHeaderRenameDraft(activeConversationMeta.title);
                        setHeaderRenamingTitle(true);
                      }}
                      title={isFreshBlank ? 'New chat' : `${activeConversationMeta.title} — Click to rename`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        maxWidth: '100%',
                        padding: 0,
                        border: 'none',
                        background: 'transparent',
                        color: studioTheme.textPrimary,
                        fontSize: 15,
                        fontWeight: 650,
                        letterSpacing: '-0.015em',
                        cursor: isFreshBlank ? 'default' : 'pointer',
                        minWidth: 0,
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {isFreshBlank ? agentLabel : activeConversationMeta.title}
                      </span>
                    </button>
                  )}
                  {liveStatusText && (
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 520,
                        color: isStatusAccent ? studioTheme.tgAccent : studioTheme.textMuted,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        lineHeight: 1.2,
                      }}
                    >
                      {liveStatusText}
                    </span>
                  )}
                </div>
              </div>
            );
          })()}

          {isSettingsView && (() => {
            const isMobileSectionDetail = isCompactSettings && !mobileSettingsShowList;
            const activeSectionTitle =
              settingsTab === 'profile'
                ? 'Account'
                : settingsTab === 'voice'
                  ? 'Voice & Style'
                  : settingsTab === 'vault'
                    ? 'Balances & Limits'
                    : settingsTab === 'watchers'
                      ? 'Always Watching'
                      : settingsTab === 'treasury'
                        ? 'Treasury & MultiSig'
                        : settingsTab === 'memory'
                          ? 'Memory & Backup'
                          : 'Security';
            return (
              <>
                <button
                  type="button"
                  onClick={() => {
                    if (isMobileSectionDetail) {
                      setMobileSettingsShowList(true);
                      if (settingsMainRef.current) settingsMainRef.current.scrollTop = 0;
                    } else {
                      setSidebarPanelMode('chats');
                      navigateView('hub');
                    }
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    background: 'transparent',
                    border: 'none',
                    color: studioTheme.textSecondary,
                    padding: '6px 8px 6px 2px',
                    minHeight: 36,
                    borderRadius: 8,
                    fontSize: 13.5,
                    fontWeight: 550,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <line x1="19" y1="12" x2="5" y2="12" />
                    <polyline points="12 19 5 12 12 5" />
                  </svg>
                  <span>
                    {isMobileSectionDetail
                      ? 'Settings'
                      : 'Back to Chat'}
                  </span>
                </button>
                <span
                  aria-hidden="true"
                  style={{
                    width: 1,
                    height: 16,
                    background: studioTheme.sidebarBorder,
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontSize: 15,
                    fontWeight: 650,
                    letterSpacing: '-0.015em',
                    color: studioTheme.textPrimary,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {activeSectionTitle}
                </span>
              </>
            );
          })()}
        </div>

        {/* Right: Header Actions (Deposit, Bell, More ⋮ — Single Inline Search lives in Left Sidebar) */}
        <div
          className="luma-header-actions"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: isMobile ? 2 : 6,
            justifyContent: 'flex-end',
            minWidth: 0,
            flexShrink: 0,
          }}
        >
          {isSettingsView && isCompactSettings && !mobileSettingsShowList && authSession && (
            <button
              type="button"
              onClick={() => {
                setSidebarPanelMode('chats');
                navigateView('hub');
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                background: 'transparent',
                border: 'none',
                color: studioTheme.tgAccent,
                borderRadius: 8,
                padding: '6px 8px',
                minHeight: 36,
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              Done
            </button>
          )}

          {!marketTickerEnabled && !isMobile && !isSettingsView && (
            <button
              type="button"
              onClick={() => void handleToggleMarketPref('marketTickerEnabled', true)}
              title="Show Live Wire (News, Graded Bets & Perps)"
              aria-label="Show Live Wire"
              style={{
                height: 32,
                padding: '0 11px',
                borderRadius: 999,
                border: `1px solid ${studioTheme.tgHeaderBorder}`,
                background: studioTheme.tgSearchBg,
                color: studioTheme.textPrimary,
                fontSize: 12,
                fontWeight: 580,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                flexShrink: 0,
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: '#fb3401',
                  flexShrink: 0,
                }}
              />
              <span>Live Wire</span>
            </button>
          )}

          {authSession && !isMobile && !isSettingsView && (
            <button
              type="button"
              onClick={() => {
                setOnboardingInitialStep('deposit');
                setOnboardingFlowOpen(true);
              }}
              aria-label="Deposit funds"
              style={{
                height: 32,
                padding: '0 14px',
                borderRadius: 999,
                border: `1px solid ${studioTheme.isDark ? 'rgba(244, 152, 128, 0.32)' : 'rgba(224, 109, 83, 0.24)'}`,
                background: studioTheme.isDark ? 'rgba(244, 152, 128, 0.22)' : '#ffd9cc',
                color: studioTheme.isDark ? '#ffe0d6' : '#6e1e08',
                fontSize: 12.5,
                fontWeight: 650,
                letterSpacing: '-0.01em',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                flexShrink: 0,
                boxShadow: studioTheme.isDark
                  ? '0 4px 12px rgba(0, 0, 0, 0.26)'
                  : '0 3px 10px rgba(224, 109, 83, 0.14)',
              }}
            >
              <span>Deposit</span>
            </button>
          )}

          {authSession && (
            <button
              type="button"
              onClick={() => setNotificationsOpen((prev) => !prev)}
              aria-expanded={notificationsOpen}
              aria-label={
                unreadNotificationCount > 0
                  ? `Notifications (${unreadNotificationCount} unread)`
                  : 'Open Notifications'
              }
              title={
                unreadNotificationCount > 0
                  ? `${unreadNotificationCount} unread notification(s)`
                  : 'Notifications'
              }
              style={{
                position: 'relative',
                width: 38,
                height: 38,
                borderRadius: '50%',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: notificationsOpen ? studioTheme.sidebarHoverBg : 'transparent',
                border: 'none',
                color: notificationsOpen ? studioTheme.tgAccent : studioTheme.textSecondary,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.95"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.73 21a2 2 0 0 1-3.46 0" />
              </svg>
              {unreadNotificationCount > 0 && (
                <span
                  style={{
                    position: 'absolute',
                    top: 4,
                    right: 4,
                    minWidth: 16,
                    height: 16,
                    padding: '0 4px',
                    borderRadius: 999,
                    background: '#d42b00',
                    color: '#ffffff',
                    fontSize: 9.5,
                    fontWeight: 750,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    border: `1.5px solid ${studioTheme.tgHeaderBg}`,
                    lineHeight: 1,
                  }}
                >
                  {unreadNotificationCount > 9 ? '9+' : unreadNotificationCount}
                </span>
              )}
            </button>
          )}

          {/* Telegram Chat Header More (⋮) Popover (Conversation Actions Only) */}
          {authSession && !isSettingsView && !showKimiHero && (
            <div ref={chatHeaderMenuRef} style={{ position: 'relative', flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => setChatHeaderMenuOpen((v) => !v)}
                aria-expanded={chatHeaderMenuOpen}
                aria-label="Chat options"
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: '50%',
                  border: 'none',
                  outline: 'none',
                  background: chatHeaderMenuOpen ? studioTheme.sidebarHoverBg : 'transparent',
                  color: studioTheme.textSecondary,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <circle cx="12" cy="5.5" r="1.75" />
                  <circle cx="12" cy="12" r="1.75" />
                  <circle cx="12" cy="18.5" r="1.75" />
                </svg>
              </button>

              {chatHeaderMenuOpen && (
                <div
                  role="menu"
                  aria-label="Conversation options"
                  style={{
                    position: 'absolute',
                    top: 44,
                    right: 0,
                    width: 190,
                    background: studioTheme.tgMenuBg,
                    backdropFilter: 'blur(32px) saturate(190%)',
                    WebkitBackdropFilter: 'blur(32px) saturate(190%)',
                    border: `1px solid ${studioTheme.tgMenuBorder}`,
                    borderRadius: 14,
                    padding: 6,
                    boxShadow: studioTheme.tgMenuShadow,
                    zIndex: 130,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setChatHeaderMenuOpen(false);
                      setHeaderRenameDraft(activeConversationMeta.title);
                      setHeaderRenamingTitle(true);
                    }}
                    style={{
                      width: '100%',
                      padding: '9px 12px',
                      borderRadius: 9,
                      border: 'none',
                      background: 'transparent',
                      color: studioTheme.textPrimary,
                      fontSize: 13.5,
                      fontWeight: 520,
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    Rename Chat
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setChatHeaderMenuOpen(false);
                      handleTogglePinConversation(activeConversationId);
                    }}
                    style={{
                      width: '100%',
                      padding: '9px 12px',
                      borderRadius: 9,
                      border: 'none',
                      background: 'transparent',
                      color: studioTheme.textPrimary,
                      fontSize: 13.5,
                      fontWeight: 520,
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    {activeConversationMeta.pinned ? 'Unpin Chat' : 'Pin Chat'}
                  </button>
                  <div style={{ height: 1, background: studioTheme.tgHeaderBorder, margin: '3px 8px' }} />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setChatHeaderMenuOpen(false);
                      handleDeleteConversation(activeConversationId);
                    }}
                    style={{
                      width: '100%',
                      padding: '9px 12px',
                      borderRadius: 9,
                      border: 'none',
                      background: 'transparent',
                      color: '#e11d48',
                      fontSize: 13.5,
                      fontWeight: 540,
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    Delete Chat
                  </button>
                </div>
              )}
            </div>
          )}

          {!authSession && !isSettingsView && (
            <button
              ref={headerProfileRef}
              type="button"
              onClick={() => router.push('/login')}
              aria-label="Log in"
              style={{
                height: 34,
                padding: '0 14px',
                borderRadius: 999,
                border: 'none',
                background: studioTheme.isDark ? '#f4f4f5' : '#0f172a',
                color: studioTheme.isDark ? '#0b0b0d' : '#ffffff',
                fontSize: 13,
                fontWeight: 620,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              Log in
            </button>
          )}
        </div>
        </div>
      </header>

      {/* Mobile Compact TV-News Top Marquee (offset cleanly below floating glass pill header) */}
      {isMobile && !isSettingsView && (marketTickerEnabled || liveWireWatcherFocus) && (
        <div
          style={{
            marginTop: 'calc(68px + env(safe-area-inset-top, 0px))',
            padding: '0 10px',
            zIndex: 25,
            flexShrink: 0,
          }}
        >
          <MarketNewsMarquee
            enabled={marketTickerEnabled}
            layout="bar"
            isMobile={true}
            watcherFocus={liveWireWatcherFocus}
            recentWatcherAlerts={notificationInbox}
            marketAlertsEnabled={marketAlertsEnabled}
            onToggleMarketAlerts={(next) => void handleToggleMarketPref('marketAlertsEnabled', next)}
            onChangeWatcherFocus={setLiveWireWatcherFocus}
            onOpenTreasury={(chain) => {
              if (chain === 'stellar') {
                setVaultChainTab('stellar');
                openSettings('vault', true);
                return;
              }
              if (chain) setTreasuryRail(chain);
              openSettings('treasury', true);
            }}
            onOpenFullWatchersSettings={() => openSettings('watchers', true)}
            onSelectPrompt={(prompt) => {
              navigateView('chat');
              void sendVoiceOrChatPrompt(prompt);
            }}
            onDisable={() => void handleToggleMarketPref('marketTickerEnabled', false)}
          />
        </div>
      )}

      {/* Safe Update Modal (user chooses Update or Cancel; preserves chat box text, conversation & ongoing activity) */}
      <AppUpdateFlashBanner
        onBeforeRefresh={flushAllWorkspaceState}
        hasOngoingActivity={Boolean(
          aiState === 'thinking' ||
            aiState === 'speaking' ||
            liveProgressRun?.steps.some((s) => s.status === 'running') ||
            isLiveActive ||
            isStartingMic ||
            isLiveConnecting ||
            launching ||
            stagingReceived ||
            Boolean(tradingAction)
        )}
        ongoingActivityLabel={
          launching || stagingReceived || tradingAction
            ? 'your active transaction'
            : aiState === 'thinking' || liveProgressRun?.steps.some((s) => s.status === 'running')
              ? 'your active AI response'
              : aiState === 'speaking'
                ? 'voice playback'
                : isLiveActive || isStartingMic || isLiveConnecting
                  ? 'your live voice session'
                  : undefined
        }
        isMobile={isMobile}
      />

      {/* Live WebSocket System Alert Notification Frame (auto-dismissing toast; clicking engages inside Live Wire) */}
      <SystemAlertNotificationFrame
        alerts={marketAlertsEnabled ? liveSystemAlerts : []}
        onDismiss={(id) => setLiveSystemAlerts((prev) => prev.filter((a) => a.id !== id))}
        onDismissAll={() => setLiveSystemAlerts([])}
        onOpenNotifications={() => setNotificationsOpen(true)}
        onSelectAlert={(alert) => {
          if (!marketTickerEnabled) {
            void handleToggleMarketPref('marketTickerEnabled', true);
          }
          setNotificationsOpen(false);
          setLiveWireWatcherFocus({ kind: 'watcher_alert', alert });
        }}
        onInspectInChat={(prompt) => {
          setComposerDraftInjection({ text: prompt, nonce: Date.now() });
          navigateView('chat');
        }}
        isMobile={isMobile}
        rightOffsetPx={
          !isMobile && !isSettingsView && (marketTickerEnabled || liveWireWatcherFocus)
            ? liveWireWatcherFocus
              ? 332
              : 284
            : 18
        }
      />

      {/* Header Bell Notifications Popover (standard-app inbox; engaging watchers opens directly inside Live Wire) */}
      <NotificationsPopover
        open={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
        items={notificationInbox}
        unreadCount={unreadNotificationCount}
        onMarkRead={(id) =>
          setNotificationInbox((prev) =>
            prev.map((item) => (item.id === id ? { ...item, read: true } : item))
          )
        }
        onMarkAllRead={() =>
          setNotificationInbox((prev) => prev.map((item) => ({ ...item, read: true })))
        }
        onDismissItem={(id) =>
          setNotificationInbox((prev) => prev.filter((item) => item.id !== id))
        }
        onClearAll={() => setNotificationInbox([])}
        onInspectInChat={(prompt) => {
          setComposerDraftInjection({ text: prompt, nonce: Date.now() });
          navigateView('chat');
        }}
        onOpenTreasury={() => openSettings('treasury', true)}
        onOpenWatchersSettings={() => openSettings('watchers', true)}
        onEngageWatcherAlert={(item) => {
          if (!marketTickerEnabled) {
            void handleToggleMarketPref('marketTickerEnabled', true);
          }
          if (isSettingsView) {
            navigateView('chat');
          }
          setLiveWireWatcherFocus({ kind: 'watcher_alert', alert: item });
        }}
        onOpenWatchersInLiveWire={() => {
          if (!marketTickerEnabled) {
            void handleToggleMarketPref('marketTickerEnabled', true);
          }
          if (isSettingsView) {
            navigateView('chat');
          }
          setLiveWireWatcherFocus({ kind: 'watchers_hub' });
        }}
        isMobile={isMobile}
        rightOffsetPx={
          !isMobile && !isSettingsView && (marketTickerEnabled || liveWireWatcherFocus)
            ? liveWireWatcherFocus
              ? 332
              : 284
            : 20
        }
      />

      {authSession && reauthRequired && (
        <div
          style={{
            width: '100%',
            maxWidth: 1180,
            margin: '0 auto 8px',
            padding: isMobile ? '0 16px' : '0 32px',
            boxSizing: 'border-box',
            zIndex: 24,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: isMobile ? 'flex-start' : 'center',
              justifyContent: 'space-between',
              flexDirection: isMobile ? 'column' : 'row',
              gap: 10,
              background: 'rgba(14, 14, 14, 0.94)',
              border: '1px solid rgba(251, 52, 1, 0.36)',
              borderRadius: 12,
              padding: isMobile ? '11px 13px' : '11px 16px',
              backdropFilter: 'blur(12px)',
              WebkitBackdropFilter: 'blur(12px)',
              boxShadow: '0 14px 32px rgba(0, 0, 0, 0.45)',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: '#ffefe9' }}>
                Reconnect Google Session ({authSession.gmail})
              </span>
              <span
                style={{ fontSize: 11.5, color: 'rgba(255, 241, 236, 0.72)', lineHeight: 1.4 }}
              >
                {reauthReason ||
                  'Your session expired on this device. Continue with Google to resume right where you left off.'}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => {
                  startGoogleOAuthRedirect('login').catch((err) =>
                    alert(err instanceof Error ? err.message : String(err))
                  );
                }}
                style={{
                  background: '#ffefe9',
                  border: '1px solid rgba(255, 239, 233, 0.2)',
                  color: '#111111',
                  borderRadius: 10,
                  padding: '8px 14px',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                Continue with Google
              </button>
              <button
                type="button"
                onClick={() => setReauthRequired(false)}
                aria-label="Dismiss session notice"
                style={{
                  background: 'rgba(255, 255, 255, 0.08)',
                  border: '1px solid rgba(255, 255, 255, 0.16)',
                  color: 'rgba(255, 247, 237, 0.78)',
                  borderRadius: 10,
                  padding: '8px 10px',
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Later
              </button>
            </div>
          </div>
        </div>
      )}

      {isSettingsView ? (
        <main
          ref={settingsMainRef}
          onScroll={(e) => {
            handleSettingsScroll(e.currentTarget.scrollTop);
          }}
          className="iwallet-settings-scroll"
          style={{
            position: 'relative',
            zIndex: 12,
            flex: 1,
            width: '100%',
            maxWidth: '100%',
            minHeight: 0,
            overflowY: 'auto',
            overflowX: 'hidden',
            WebkitOverflowScrolling: 'touch',
            overscrollBehavior: 'contain',
            touchAction: 'pan-y',
            boxSizing: 'border-box',
            padding: isCompactSettings
              ? '16px 16px calc(44px + env(safe-area-inset-bottom, 0px))'
              : '28px 32px 64px',
          }}
        >
          <style>{`
            .iwallet-settings-scroll {
              scrollbar-width: thin;
              scrollbar-color: var(--iw-border-strong) transparent;
            }
            @media (min-width: 841px) {
              .iwallet-settings-scroll {
                scrollbar-gutter: stable both-edges;
              }
            }
            .iwallet-settings-scroll::-webkit-scrollbar {
              width: 6px;
              height: 6px;
            }
            .iwallet-settings-scroll::-webkit-scrollbar-track {
              background: transparent;
            }
            .iwallet-settings-scroll::-webkit-scrollbar-thumb {
              background: var(--iw-border-strong);
              border-radius: 999px;
            }
          `}</style>

          <div
            style={{
              width: '100%',
              maxWidth: 1000,
              margin: '0 auto',
              minWidth: 0,
            }}
          >
            {(() => {
              const settingsNavItems = [
                {
                  id: 'profile' as const,
                  title: 'Account',
                  subtitle: 'Profile, handle & networks',
                },
                {
                  id: 'voice' as const,
                  title: 'Voice & Style',
                  subtitle: `${voicePersona.voiceName} · ${voicePersona.gender}`,
                },
                {
                  id: 'vault' as const,
                  title: 'Balances & Limits',
                  subtitle: 'Spending caps & trusted allowlist',
                },
                {
                  id: 'watchers' as const,
                  title: 'Always Watching',
                  subtitle: 'Background monitors, watchlist & alerts',
                },
                {
                  id: 'treasury' as const,
                  title: 'Treasury & MultiSig',
                  subtitle: 'Sui MultiSig & Solana Squads V4 policies',
                },
                {
                  id: 'memory' as const,
                  title: 'Memory & Backup',
                  subtitle: 'MemWal cloud backups & notes',
                },
                {
                  id: 'security' as const,
                  title: 'Security',
                  subtitle:
                    localZkSecretStatus.checked &&
                    !localZkSecretStatus.hasLocalSecret &&
                    authSession.custodyMode !== 'agent-seal'
                      ? 'Device ZK key required'
                      : 'ZK key backup & rotation',
                },
              ];

              const renderNavIcon = (id: SettingsTabId, opacity: number, size = 15) => {
                if (id === 'profile') {
                  return (
                    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity, flexShrink: 0 }}>
                      <circle cx="12" cy="8" r="4" />
                      <path d="M4 20a8 8 0 0 1 16 0" />
                    </svg>
                  );
                }
                if (id === 'voice') {
                  return (
                    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity, flexShrink: 0 }}>
                      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                      <line x1="12" y1="19" x2="12" y2="22" />
                    </svg>
                  );
                }
                if (id === 'vault') {
                  return (
                    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity, flexShrink: 0 }}>
                      <rect x="2" y="5" width="20" height="14" rx="2" />
                      <line x1="2" y1="10" x2="22" y2="10" />
                    </svg>
                  );
                }
                if (id === 'watchers') {
                  return (
                    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity, flexShrink: 0 }}>
                      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  );
                }
                if (id === 'treasury') {
                  return (
                    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity, flexShrink: 0 }}>
                      <path d="M3 21h18" />
                      <path d="M5 21V7l7-4 7 4v14" />
                      <path d="M9 21v-6h6v6" />
                    </svg>
                  );
                }
                if (id === 'memory') {
                  return (
                    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity, flexShrink: 0 }}>
                      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                    </svg>
                  );
                }
                return (
                  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ opacity, flexShrink: 0 }}>
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  </svg>
                );
              };

              if (isCompactSettings && mobileSettingsShowList) {
                return (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 16,
                      width: '100%',
                      minWidth: 0,
                    }}
                  >
                    {/* Mobile Profile Summary Card */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 13,
                        padding: '14px 16px',
                        borderRadius: 16,
                        background: studioTheme.isDark ? '#111114' : '#ffffff',
                        border: `1px solid ${studioTheme.isDark ? '#24242b' : '#e5e7eb'}`,
                        minWidth: 0,
                      }}
                    >
                      {authSession.googlePicture ? (
                        <img
                          src={authSession.googlePicture}
                          alt=""
                          referrerPolicy="no-referrer"
                          style={{
                            width: 44,
                            height: 44,
                            borderRadius: '50%',
                            objectFit: 'cover',
                            border: `1px solid ${studioTheme.composerBorder}`,
                            flexShrink: 0,
                          }}
                        />
                      ) : (
                        <span
                          style={{
                            width: 44,
                            height: 44,
                            borderRadius: '50%',
                            background: studioTheme.isDark ? '#27272e' : '#111827',
                            color: '#ffffff',
                            fontSize: 16,
                            fontWeight: 600,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          {(authSession.googleName || authSession.gmail || 'U').slice(0, 1).toUpperCase()}
                        </span>
                      )}
                      <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span
                          style={{
                            fontSize: 15,
                            fontWeight: 600,
                            letterSpacing: '-0.01em',
                            color: studioTheme.textPrimary,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {authSession.googleName || authSession.gmail}
                        </span>
                        <span
                          style={{
                            fontSize: 12.5,
                            fontFamily: authSession.iwalletSuinsName
                              ? 'ui-monospace, SFMono-Regular, Menlo, monospace'
                              : 'inherit',
                            color: studioTheme.textMuted,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {authSession.iwalletSuinsName || authSession.gmail}
                        </span>
                      </div>
                    </div>

                    {/* Native Mobile Vertical Settings Menu (no horizontal slider) */}
                    <nav
                      aria-label="Settings sections"
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        borderRadius: 16,
                        overflow: 'hidden',
                        background: studioTheme.isDark ? '#111114' : '#ffffff',
                        border: `1px solid ${studioTheme.isDark ? '#24242b' : '#e5e7eb'}`,
                      }}
                    >
                      {settingsNavItems.map((item, idx) => {
                        const showSecurityKeyNeeded =
                          item.id === 'security' &&
                          localZkSecretStatus.checked &&
                          !localZkSecretStatus.hasLocalSecret &&
                          authSession.custodyMode !== 'agent-seal';
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setSettingsTab(item.id);
                              setMobileSettingsShowList(false);
                              if (settingsMainRef.current) settingsMainRef.current.scrollTop = 0;
                            }}
                            style={{
                              width: '100%',
                              textAlign: 'left',
                              padding: '13px 16px',
                              minHeight: 58,
                              border: 'none',
                              borderTop:
                                idx === 0
                                  ? 'none'
                                  : `1px solid ${studioTheme.isDark ? '#1f1f26' : '#f1f3f5'}`,
                              background: 'transparent',
                              color: studioTheme.textPrimary,
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 12,
                            }}
                          >
                            <span style={{ display: 'flex', alignItems: 'center', gap: 13, minWidth: 0, flex: 1 }}>
                              <span
                                style={{
                                  width: 34,
                                  height: 34,
                                  borderRadius: 10,
                                  background: studioTheme.isDark ? '#19191f' : '#f3f4f6',
                                  color: studioTheme.textSecondary,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  flexShrink: 0,
                                }}
                              >
                                {renderNavIcon(item.id, 0.9, 16)}
                              </span>
                              <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
                                <span
                                  style={{
                                    fontSize: 14.5,
                                    fontWeight: 550,
                                    color: studioTheme.textPrimary,
                                    letterSpacing: '-0.01em',
                                  }}
                                >
                                  {item.title}
                                </span>
                                <span
                                  style={{
                                    fontSize: 12,
                                    color: showSecurityKeyNeeded
                                      ? studioTheme.accent
                                      : studioTheme.textMuted,
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    textTransform: item.id === 'voice' ? 'capitalize' : undefined,
                                  }}
                                >
                                  {item.subtitle}
                                </span>
                              </span>
                            </span>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                              {showSecurityKeyNeeded && (
                                <span
                                  title="Device ZK key needed"
                                  style={{
                                    width: 7,
                                    height: 7,
                                    borderRadius: '50%',
                                    background: studioTheme.accent,
                                  }}
                                />
                              )}
                              <svg
                                width="15"
                                height="15"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.9"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                                style={{ color: studioTheme.textMuted, opacity: 0.7 }}
                              >
                                <polyline points="9 18 15 12 9 6" />
                              </svg>
                            </span>
                          </button>
                        );
                      })}
                    </nav>

                    {/* Single Quiet Sign-Out Action (Mobile Settings Index) */}
                    <button
                      type="button"
                      onClick={handleLogout}
                      style={{
                        width: '100%',
                        minHeight: 50,
                        padding: '12px 16px',
                        borderRadius: 14,
                        background: studioTheme.isDark ? '#111114' : '#ffffff',
                        border: `1px solid ${studioTheme.isDark ? '#24242b' : '#e5e7eb'}`,
                        color: studioTheme.textSecondary,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        fontSize: 14,
                        fontWeight: 550,
                      }}
                    >
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                        style={{ opacity: 0.78 }}
                      >
                        <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                        <polyline points="16 17 21 12 16 7" />
                        <line x1="21" y1="12" x2="9" y2="12" />
                      </svg>
                      <span>Sign out</span>
                    </button>
                  </div>
                );
              }

              const showInlineSettingsAside = !isCompactSettings && !sidebarOpen;
              return (
            /* Settings Workspace: Telegram Left Sidebar handles section switching on desktop */
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: showInlineSettingsAside ? '220px minmax(0, 1fr)' : 'minmax(0, 1fr)',
                gap: showInlineSettingsAside ? 36 : 0,
                alignItems: 'start',
                width: '100%',
                maxWidth: showInlineSettingsAside ? 1000 : 820,
                margin: '0 auto',
                minWidth: 0,
              }}
            >
              {showInlineSettingsAside && (
              <aside
                style={{
                  position: 'sticky',
                  top: 24,
                  background: 'transparent',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 16,
                  minWidth: 0,
                }}
              >
                {/* Compact Identity Header in Sidebar */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '2px 8px 14px',
                    borderBottom: `1px solid ${studioTheme.sidebarBorder}`,
                    minWidth: 0,
                  }}
                >
                  {authSession.googlePicture ? (
                    <img
                      src={authSession.googlePicture}
                      alt=""
                      referrerPolicy="no-referrer"
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: '50%',
                        objectFit: 'cover',
                        border: `1px solid ${studioTheme.composerBorder}`,
                        flexShrink: 0,
                      }}
                    />
                  ) : (
                    <span
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: '50%',
                        background: studioTheme.isDark ? '#27272e' : '#111827',
                        color: '#ffffff',
                        fontSize: 13,
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {(authSession.googleName || authSession.gmail || 'U').slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                    <span
                      style={{
                        fontSize: 13.5,
                        fontWeight: 600,
                        letterSpacing: '-0.01em',
                        color: studioTheme.textPrimary,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {authSession.googleName || authSession.gmail}
                    </span>
                    <span
                      style={{
                        fontSize: 11.5,
                        fontFamily: authSession.iwalletSuinsName
                          ? 'ui-monospace, SFMono-Regular, Menlo, monospace'
                          : 'inherit',
                        color: studioTheme.textMuted,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {authSession.iwalletSuinsName || authSession.gmail}
                    </span>
                  </div>
                </div>

                <nav
                  aria-label="Settings sections"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  {settingsNavItems.map((item) => {
                    const active = settingsTab === item.id;
                    const showSecurityKeyNeeded =
                      item.id === 'security' &&
                      localZkSecretStatus.checked &&
                      !localZkSecretStatus.hasLocalSecret &&
                      authSession.custodyMode !== 'agent-seal';
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setSettingsTab(item.id);
                          if (settingsMainRef.current) settingsMainRef.current.scrollTop = 0;
                        }}
                        style={{
                          textAlign: 'left',
                          padding: '8px 10px',
                          borderRadius: 9,
                          border: 'none',
                          background: active
                            ? studioTheme.isDark
                              ? '#1a1a21'
                              : '#f3f4f6'
                            : 'transparent',
                          color: active ? studioTheme.textPrimary : studioTheme.textSecondary,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                          fontSize: 13,
                          fontWeight: active ? 600 : 500,
                          transition: 'background-color 0.14s ease, color 0.14s ease',
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
                          {renderNavIcon(item.id, active ? 0.95 : 0.65, 15)}
                          <span>{item.title}</span>
                        </span>
                        {showSecurityKeyNeeded && (
                          <span
                            title="Device ZK key needed"
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: '50%',
                              background: studioTheme.accent,
                              flexShrink: 0,
                            }}
                          />
                        )}
                      </button>
                    );
                  })}
                </nav>

                <div
                  style={{
                    paddingTop: 10,
                    borderTop: `1px solid ${studioTheme.sidebarBorder}`,
                  }}
                >
                  <button
                    type="button"
                    onClick={handleLogout}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      padding: '8px 10px',
                      borderRadius: 9,
                      border: 'none',
                      background: 'transparent',
                      color: studioTheme.textMuted,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 9,
                      fontSize: 13,
                      fontWeight: 500,
                      transition: 'color 0.14s ease',
                    }}
                  >
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      style={{ opacity: 0.72 }}
                    >
                      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                      <polyline points="16 17 21 12 16 7" />
                      <line x1="21" y1="12" x2="9" y2="12" />
                    </svg>
                    <span>Sign out</span>
                  </button>
                </div>
              </aside>
              )}

              {/* Active Settings Panel (unified mature styling across all tabs in Light & Dark) */}
              <div
                className="iw-light-adapt iw-settings-mature"
                style={{
                  minWidth: 0,
                  width: '100%',
                  maxWidth: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 20,
                }}
              >
                {settingsTab === 'profile' && (
                  <>
                  <section
                    aria-label="Account details"
                    style={{
                      background: studioTheme.isDark ? '#111114' : '#ffffff',
                      border: `1px solid ${studioTheme.isDark ? '#24242b' : '#e5e7eb'}`,
                      borderRadius: 16,
                      padding: isMobile ? 18 : 24,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 16,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 10,
                        paddingBottom: 14,
                        borderBottom: `1px solid ${studioTheme.isDark ? '#222229' : '#eceef2'}`,
                      }}
                    >
                      <div>
                        <div
                          style={{
                            fontSize: 15.5,
                            fontWeight: 650,
                            letterSpacing: '-0.01em',
                            color: studioTheme.textPrimary,
                          }}
                        >
                          Account Details
                        </div>
                        <div
                          style={{
                            fontSize: 12.5,
                            color: studioTheme.textMuted,
                            marginTop: 2,
                          }}
                        >
                          Your email, payment handle, and assistant identity.
                        </div>
                      </div>
                      {authSession.iwalletIdentityId && (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            fontSize: 11.5,
                            fontWeight: 550,
                            padding: '4px 10px',
                            borderRadius: 999,
                            background: studioTheme.isDark ? '#18181f' : '#f8f9fb',
                            border: `1px solid ${studioTheme.isDark ? '#272730' : '#e5e7eb'}`,
                            color: studioTheme.textSecondary,
                          }}
                        >
                          <span
                            aria-hidden="true"
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: '50%',
                              background: '#10b981',
                            }}
                          />
                          <span>Active</span>
                        </span>
                      )}
                    </div>

                    {!authSession.iwalletIdentityId ? (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 12,
                          padding: '14px 16px',
                          borderRadius: 12,
                          background: studioTheme.isDark ? '#16161c' : '#f9fafb',
                          border: `1px solid ${studioTheme.isDark ? '#272730' : '#e5e7eb'}`,
                        }}
                      >
                        <div style={{ fontSize: 13, color: studioTheme.textSecondary, lineHeight: 1.5 }}>
                          Signed in as <strong style={{ color: studioTheme.textPrimary }}>{authSession.gmail}</strong>. Choose a name for your assistant to finish setting up your account.
                        </div>
                        <button
                          type="button"
                          onClick={() => setEditingAgentVoiceModal(true)}
                          style={{
                            alignSelf: 'flex-start',
                            background: studioTheme.isDark ? '#f4f4f5' : '#111827',
                            border: 'none',
                            color: studioTheme.isDark ? '#111114' : '#ffffff',
                            borderRadius: 9,
                            padding: '8px 16px',
                            fontSize: 12.5,
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Choose Assistant Name
                        </button>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', fontSize: 13 }}>
                        {/* Email row */}
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 12,
                            flexWrap: 'wrap',
                            padding: '11px 0',
                            borderBottom: `1px solid ${studioTheme.isDark ? '#1d1d24' : '#f1f3f5'}`,
                          }}
                        >
                          <span style={{ color: studioTheme.textMuted, fontWeight: 500 }}>Email</span>
                          <span style={{ color: studioTheme.textPrimary, fontWeight: 550 }}>
                            {authSession.gmail}
                          </span>
                        </div>

                        {/* Payment Handle row */}
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 12,
                            flexWrap: 'wrap',
                            padding: '11px 0',
                            borderBottom: `1px solid ${studioTheme.isDark ? '#1d1d24' : '#f1f3f5'}`,
                          }}
                        >
                          <span style={{ color: studioTheme.textMuted, fontWeight: 500 }}>Payment handle</span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span
                              style={{
                                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                fontSize: 12.5,
                                color: studioTheme.textPrimary,
                                fontWeight: 550,
                              }}
                            >
                              {authSession.iwalletSuinsName || 'Not set'}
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
                                  background: studioTheme.isDark ? '#18181f' : '#ffffff',
                                  border: `1px solid ${studioTheme.isDark ? '#2a2a34' : '#d1d5db'}`,
                                  color: studioTheme.textSecondary,
                                  borderRadius: 7,
                                  padding: '3px 9px',
                                  fontSize: 11.5,
                                  fontWeight: 500,
                                  cursor: 'pointer',
                                }}
                              >
                                {copiedReceiptField === authSession.iwalletSuinsName ? 'Copied' : 'Copy'}
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Assistant Name row */}
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 12,
                            flexWrap: 'wrap',
                            padding: '11px 0',
                            borderBottom: `1px solid ${studioTheme.isDark ? '#1d1d24' : '#f1f3f5'}`,
                          }}
                        >
                          <span style={{ color: studioTheme.textMuted, fontWeight: 500 }}>
                            Assistant name
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ color: studioTheme.textPrimary, fontWeight: 550 }}>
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
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 5,
                                  background: studioTheme.isDark ? '#18181f' : '#ffffff',
                                  border: `1px solid ${studioTheme.isDark ? '#2a2a34' : '#d1d5db'}`,
                                  color: studioTheme.textSecondary,
                                  borderRadius: 7,
                                  padding: '3px 9px',
                                  fontSize: 11.5,
                                  fontWeight: 500,
                                  cursor: 'pointer',
                                }}
                                title="Hear pronunciation"
                              >
                                <svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                                  <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                                </svg>
                                <span>Listen</span>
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
                                setEditingAgentVoiceModal(true);
                              }}
                              style={{
                                background: studioTheme.isDark ? '#18181f' : '#ffffff',
                                border: `1px solid ${studioTheme.isDark ? '#2a2a34' : '#d1d5db'}`,
                                color: studioTheme.textPrimary,
                                borderRadius: 7,
                                padding: '3px 10px',
                                fontSize: 11.5,
                                fontWeight: 500,
                                cursor: 'pointer',
                              }}
                            >
                              Edit
                            </button>
                          </div>
                        </div>

                        {/* Vault Balance row */}
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 12,
                            padding: '11px 0',
                          }}
                        >
                          <span style={{ color: studioTheme.textMuted, fontWeight: 500 }}>Vault balance</span>
                          <span
                            style={{
                              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                              fontVariantNumeric: 'tabular-nums',
                              color: studioTheme.textPrimary,
                              fontWeight: 600,
                              fontSize: 13.5,
                            }}
                          >
                            {activeAgentSui}
                          </span>
                        </div>

                        {/* Explorer & Vault Address Disclosure */}
                        <details
                          style={{
                            borderTop: `1px solid ${studioTheme.isDark ? '#1d1d24' : '#f1f3f5'}`,
                            paddingTop: 12,
                            marginTop: 2,
                            fontSize: 12,
                            color: studioTheme.textSecondary,
                          }}
                        >
                          <summary
                            style={{
                              cursor: 'pointer',
                              fontWeight: 550,
                              color: studioTheme.textSecondary,
                              userSelect: 'none',
                            }}
                          >
                            Wallet address &amp; explorer links
                          </summary>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span style={{ color: studioTheme.textMuted }}>Vault address (Suiscan)</span>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <a
                                  href={`https://suiscan.xyz/testnet/account/${verifiedIdentityId || authSession.iwalletIdentityId}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  style={{
                                    color: studioTheme.textPrimary,
                                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                    textDecoration: 'underline',
                                    textUnderlineOffset: 3,
                                  }}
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
                                    background: studioTheme.isDark ? '#18181f' : '#ffffff',
                                    border: `1px solid ${studioTheme.isDark ? '#2a2a34' : '#d1d5db'}`,
                                    color: studioTheme.textSecondary,
                                    borderRadius: 7,
                                    padding: '2.5px 9px',
                                    fontSize: 11,
                                    cursor: 'pointer',
                                  }}
                                >
                                  {copiedReceiptField === (verifiedIdentityId || authSession.iwalletIdentityId)
                                    ? 'Copied'
                                    : 'Copy'}
                                </button>
                              </div>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                              <span style={{ color: studioTheme.textMuted }}>IIdentityV2 object</span>
                              <a
                                href={`https://suiscan.xyz/testnet/object/${verifiedIdentityId || authSession.iwalletIdentityId}`}
                                target="_blank"
                                rel="noreferrer"
                                style={{
                                  color: studioTheme.textPrimary,
                                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                  textDecoration: 'underline',
                                  textUnderlineOffset: 3,
                                }}
                              >
                                Inspect object ↗
                              </a>
                            </div>
                            {authSession.gasStationTxDigest && (
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                <span style={{ color: studioTheme.textMuted }}>Setup receipt</span>
                                <a
                                  href={`https://suiscan.xyz/testnet/tx/${authSession.gasStationTxDigest}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  style={{
                                    color: studioTheme.textPrimary,
                                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                    textDecoration: 'underline',
                                    textUnderlineOffset: 3,
                                  }}
                                >
                                  View receipt ↗
                                </a>
                              </div>
                            )}
                            {((Number(agentPortfolio?.sui?.stagedMist || 0) > 0) ||
                              (agentPortfolio?.tokens || []).some((t) => Number(t.stagedRaw || 0) > 0)) && (
                              <div
                                style={{
                                  marginTop: 4,
                                  padding: '10px 12px',
                                  borderRadius: 10,
                                  background: studioTheme.isDark ? '#16161c' : '#f9fafb',
                                  border: `1px solid ${studioTheme.isDark ? '#272730' : '#e5e7eb'}`,
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 8,
                                }}
                              >
                                <div style={{ fontSize: 11.5, color: studioTheme.textSecondary, lineHeight: 1.45 }}>
                                  Some older funds sit inside your <code>IIdentityV2.staged_balances</code> Bag. Surface them onto your vault address with one sponsored transaction so Suiscan shows your full portfolio.
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    disabled={unstagingVault}
                                    onClick={() => void handleUnstageLegacyBagToVaultAddress()}
                                    style={{
                                      background: studioTheme.isDark ? '#f4f4f5' : '#111827',
                                      border: 'none',
                                      color: studioTheme.isDark ? '#111114' : '#ffffff',
                                      borderRadius: 8,
                                      padding: '5px 12px',
                                      fontSize: 11.5,
                                      fontWeight: 550,
                                      cursor: unstagingVault ? 'wait' : 'pointer',
                                    }}
                                  >
                                    {unstagingVault ? 'Surfacing on Suiscan…' : 'Surface legacy balance'}
                                  </button>
                                  {unstageVaultStatus && (
                                    <span
                                      style={{
                                        fontSize: 11,
                                        color:
                                          unstageVaultStatus.kind === 'error'
                                            ? '#be123c'
                                            : unstageVaultStatus.kind === 'success'
                                              ? '#047857'
                                              : studioTheme.textSecondary,
                                      }}
                                    >
                                      {unstageVaultStatus.text}{' '}
                                      {unstageVaultStatus.txUrl && (
                                        <a
                                          href={unstageVaultStatus.txUrl}
                                          target="_blank"
                                          rel="noreferrer"
                                          style={{ color: studioTheme.textPrimary, textDecoration: 'underline' }}
                                        >
                                          View Tx ↗
                                        </a>
                                      )}
                                    </span>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        </details>
                      </div>
                    )}
                  </section>

                  <ChainNetworkSwitcherCard
                    chainNetworks={chainNetworks}
                    deployments={chainDeployments}
                    savingChain={savingChainNetwork}
                    statusMessage={chainNetworkStatus}
                    isMobile={isMobile}
                    onSelectSuiNetwork={(next) => void handleSwitchChainNetwork('sui', next)}
                    onSelectSolanaCluster={(next) => void handleSwitchChainNetwork('solana', next)}
                    onSelectStellarNetwork={(next) => void handleSwitchChainNetwork('stellar', next)}
                  />
                  </>
                )}

                {settingsTab === 'voice' && (
                  <section
                    aria-label="Assistant voice and speaking style"
                    style={{
                      background: studioTheme.isDark ? '#111114' : '#ffffff',
                      border: `1px solid ${studioTheme.isDark ? '#24242b' : '#e5e7eb'}`,
                      borderRadius: 16,
                      padding: isMobile ? 18 : 24,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 16,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 10,
                        flexWrap: 'wrap',
                        paddingBottom: 14,
                        borderBottom: `1px solid ${studioTheme.isDark ? '#222229' : '#eceef2'}`,
                      }}
                    >
                      <div>
                        <div
                          style={{
                            fontSize: 15.5,
                            fontWeight: 650,
                            letterSpacing: '-0.01em',
                            color: studioTheme.textPrimary,
                          }}
                        >
                          Assistant Voice &amp; Speaking Style
                        </div>
                        <div style={{ fontSize: 12.5, color: studioTheme.textMuted, marginTop: 2 }}>
                          Pick how your assistant sounds and speaks with you.
                        </div>
                      </div>
                      <span
                        style={{
                          fontSize: 11.5,
                          fontWeight: 550,
                          padding: '4px 10px',
                          borderRadius: 999,
                          background: studioTheme.isDark ? '#18181f' : '#f3f4f6',
                          border: `1px solid ${studioTheme.isDark ? '#2a2a33' : '#e5e7eb'}`,
                          color: studioTheme.textPrimary,
                          textTransform: 'capitalize',
                        }}
                      >
                        {voicePersona.voiceName} · {voicePersona.gender}
                      </span>
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr',
                        gap: 6,
                        background: studioTheme.isDark ? '#0c0c0f' : '#f3f4f6',
                        padding: 4,
                        borderRadius: 11,
                        border: `1px solid ${studioTheme.isDark ? '#23232b' : '#e5e7eb'}`,
                      }}
                    >
                      {(['feminine', 'masculine'] as const).map((g) => {
                        const selected = voicePersona.gender === g;
                        return (
                          <button
                            key={g}
                            type="button"
                            onClick={() => {
                              const currentEntry = VOICE_OPTIONS_CATALOG.find(
                                (v) => v.voiceName === voicePersona.voiceName
                              );
                              const nextVoice: UserVoicePersonaClient['voiceName'] =
                                currentEntry && currentEntry.gender === g
                                  ? voicePersona.voiceName
                                  : g === 'masculine'
                                    ? 'Charon'
                                    : 'Aoede';
                              const nextPersona: UserVoicePersonaClient = {
                                ...voicePersona,
                                gender: g,
                                voiceName: nextVoice,
                              };
                              setVoicePersona(nextPersona);
                              void handleSaveVoicePersona(false, nextPersona);
                            }}
                            style={{
                              padding: '9px 12px',
                              borderRadius: 8,
                              border: selected
                                ? `1px solid ${studioTheme.isDark ? '#32323c' : '#d1d5db'}`
                                : '1px solid transparent',
                              background: selected
                                ? studioTheme.isDark
                                  ? '#1c1c23'
                                  : '#ffffff'
                                : 'transparent',
                              color: selected ? studioTheme.textPrimary : studioTheme.textSecondary,
                              boxShadow:
                                selected && !studioTheme.isDark
                                  ? '0 1px 2px rgba(15, 23, 42, 0.06)'
                                  : 'none',
                              fontSize: 12.5,
                              fontWeight: selected ? 600 : 500,
                              cursor: 'pointer',
                              textTransform: 'capitalize',
                              transition: 'background-color 0.14s ease, color 0.14s ease',
                            }}
                          >
                            {g === 'masculine' ? 'Masculine Voices' : 'Feminine Voices'}
                          </button>
                        );
                      })}
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 10 }}>
                      {VOICE_OPTIONS_CATALOG.filter((v) => v.gender === voicePersona.gender).map((opt) => {
                        const active = voicePersona.voiceName === opt.voiceName;
                        return (
                          <button
                            key={opt.voiceName}
                            type="button"
                            onClick={() => {
                              const nextPersona: UserVoicePersonaClient = {
                                ...voicePersona,
                                gender: opt.gender,
                                voiceName: opt.voiceName,
                              };
                              setVoicePersona(nextPersona);
                              void handleSaveVoicePersona(false, nextPersona);
                            }}
                            style={{
                              textAlign: 'left',
                              padding: '12px 14px',
                              borderRadius: 12,
                              background: active
                                ? studioTheme.isDark
                                  ? '#18181f'
                                  : '#f8f9fb'
                                : studioTheme.isDark
                                  ? '#0e0e11'
                                  : '#ffffff',
                              border: active
                                ? `1.5px solid ${studioTheme.isDark ? '#e4e4e7' : '#111827'}`
                                : `1px solid ${studioTheme.isDark ? '#24242b' : '#e5e7eb'}`,
                              cursor: 'pointer',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 4,
                              transition: 'border-color 0.14s ease, background-color 0.14s ease',
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                fontSize: 13.5,
                                fontWeight: 600,
                                color: studioTheme.textPrimary,
                              }}
                            >
                              <span>{opt.label}</span>
                              {active && (
                                <span
                                  style={{
                                    width: 18,
                                    height: 18,
                                    borderRadius: '50%',
                                    background: studioTheme.isDark ? '#f4f4f5' : '#111827',
                                    color: studioTheme.isDark ? '#0b0b0d' : '#ffffff',
                                    fontSize: 10.5,
                                    fontWeight: 700,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                  }}
                                >
                                  ✓
                                </span>
                              )}
                            </div>
                            <span style={{ fontSize: 12, color: studioTheme.textSecondary, lineHeight: 1.4 }}>
                              {opt.tagline}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1.35fr 1fr', gap: 12 }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                        <label style={{ fontSize: 12, fontWeight: 600, color: studioTheme.textSecondary }}>
                          Diction &amp; Delivery
                        </label>
                        <select
                          value={voicePersona.diction}
                          onChange={(e) => {
                            const nextPersona: UserVoicePersonaClient = {
                              ...voicePersona,
                              diction: e.target.value as DictionStyleChoice,
                            };
                            setVoicePersona(nextPersona);
                            void handleSaveVoicePersona(false, nextPersona);
                          }}
                          style={{
                            width: '100%',
                            background: studioTheme.isDark ? '#0e0e11' : '#ffffff',
                            border: `1px solid ${studioTheme.isDark ? '#2c2c35' : '#d1d5db'}`,
                            borderRadius: 10,
                            padding: '9px 11px',
                            color: studioTheme.textPrimary,
                            fontSize: 13,
                            outline: 'none',
                          }}
                        >
                          {DICTION_OPTIONS_CATALOG.map((d) => (
                            <option
                              key={d.id}
                              value={d.id}
                              style={{
                                background: studioTheme.isDark ? '#141418' : '#ffffff',
                                color: studioTheme.isDark ? '#f4f4f5' : '#111827',
                              }}
                            >
                              {d.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                        <label style={{ fontSize: 12, fontWeight: 600, color: studioTheme.textSecondary }}>
                          English Accent
                        </label>
                        <select
                          value={voicePersona.accentLocale}
                          onChange={(e) => {
                            const nextPersona: UserVoicePersonaClient = {
                              ...voicePersona,
                              accentLocale: e.target.value as AccentLocaleChoice,
                            };
                            setVoicePersona(nextPersona);
                            void handleSaveVoicePersona(false, nextPersona);
                          }}
                          style={{
                            width: '100%',
                            background: studioTheme.isDark ? '#0e0e11' : '#ffffff',
                            border: `1px solid ${studioTheme.isDark ? '#2c2c35' : '#d1d5db'}`,
                            borderRadius: 10,
                            padding: '9px 11px',
                            color: studioTheme.textPrimary,
                            fontSize: 13,
                            outline: 'none',
                          }}
                        >
                          {ACCENT_OPTIONS_CATALOG.map((a) => (
                            <option
                              key={a.id}
                              value={a.id}
                              style={{
                                background: studioTheme.isDark ? '#141418' : '#ffffff',
                                color: studioTheme.isDark ? '#f4f4f5' : '#111827',
                              }}
                            >
                              {a.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                      <label style={{ fontSize: 12, fontWeight: 600, color: studioTheme.textSecondary }}>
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
                        onBlur={() => {
                          void handleSaveVoicePersona(false);
                        }}
                        placeholder="e.g. Address me as Chief, speak with crisp private-banker diction"
                        style={{
                          width: '100%',
                          background: studioTheme.isDark ? '#0e0e11' : '#ffffff',
                          border: `1px solid ${studioTheme.isDark ? '#2c2c35' : '#d1d5db'}`,
                          borderRadius: 10,
                          padding: '9px 12px',
                          color: studioTheme.textPrimary,
                          fontSize: 13,
                          outline: 'none',
                        }}
                      />
                    </div>

                    {(
                      [
                        {
                          label: 'Speaker Echo Shield',
                          desc: 'Pauses microphone upload while the AI speaks so speaker audio never echoes back into the voice field. Turn off only if wearing headphones for voice barge-in.',
                          checked: echoProtectionEnabled,
                          onToggle: () => void handleToggleVoiceSetting('echoProtectionEnabled'),
                          title: echoProtectionEnabled
                            ? 'Speaker Echo Shield is ON (recommended for speakers)'
                            : 'Speaker Echo Shield is OFF (full-duplex headphones mode)',
                        },
                        {
                          label: 'Voice Interruption (Barge-In)',
                          desc: 'Speak over the AI at any time to stop playback, cancel an action, or change your mind—even while Speaker Echo Shield is on.',
                          checked: bargeInEnabled,
                          onToggle: () => void handleToggleVoiceSetting('bargeInEnabled'),
                          title: bargeInEnabled
                            ? 'Voice interruption is ON — speak anytime to interrupt or cancel'
                            : 'Voice interruption is OFF — wait for AI speech to finish before speaking',
                        },
                        {
                          label: 'Keep Screen Awake During Voice & Agent Tasks',
                          desc: 'Uses Screen Wake Lock to prevent mobile OS sleep from killing active two-way voice sessions or ongoing tasks. Auto-releases when idle.',
                          checked: keepScreenAwake,
                          onToggle: () => void handleToggleVoiceSetting('keepScreenAwake'),
                          title: keepScreenAwake
                            ? 'Screen Wake Lock enabled during active voice and agent tasks'
                            : 'Screen Wake Lock disabled',
                        },
                      ] as const
                    ).map((toggleRow) => (
                      <div
                        key={toggleRow.label}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 14,
                          padding: '12px 14px',
                          borderRadius: 12,
                          background: studioTheme.isDark ? '#0e0e11' : '#f9fafb',
                          border: `1px solid ${studioTheme.isDark ? '#23232b' : '#e5e7eb'}`,
                        }}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, flex: 1, minWidth: 0 }}>
                          <span style={{ fontSize: 13, fontWeight: 600, color: studioTheme.textPrimary }}>
                            {toggleRow.label}
                          </span>
                          <span style={{ fontSize: 12, color: studioTheme.textSecondary, lineHeight: 1.45 }}>
                            {toggleRow.desc}
                          </span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={toggleRow.checked}
                          onClick={toggleRow.onToggle}
                          title={toggleRow.title}
                          style={{
                            width: 44,
                            height: 24,
                            borderRadius: 999,
                            padding: 2,
                            border: 'none',
                            background: toggleRow.checked
                              ? '#fb3401'
                              : studioTheme.isDark
                                ? '#32323c'
                                : '#d1d5db',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: toggleRow.checked ? 'flex-end' : 'flex-start',
                            cursor: 'pointer',
                            flexShrink: 0,
                            transition: 'background-color 0.16s ease',
                          }}
                        >
                          <span
                            style={{
                              width: 20,
                              height: 20,
                              borderRadius: '50%',
                              background: '#ffffff',
                              boxShadow: '0 1px 3px rgba(0, 0, 0, 0.28)',
                            }}
                          />
                        </button>
                      </div>
                    ))}

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 12,
                        flexWrap: 'wrap',
                        paddingTop: 6,
                      }}
                    >
                      <span style={{ fontSize: 12, color: studioTheme.textMuted, flex: 1, minWidth: 180, lineHeight: 1.45 }}>
                        {voicePersonaStatus ||
                          'Or say hands-free in Studio: "Switch to a masculine executive voice"'}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          disabled={savingVoicePersona}
                          onClick={() => void handleSaveVoicePersona(false)}
                          style={{
                            borderRadius: 10,
                            padding: '8px 16px',
                            minHeight: 36,
                            fontSize: 12.5,
                            fontWeight: 550,
                            background: studioTheme.isDark ? '#18181f' : '#ffffff',
                            border: `1px solid ${studioTheme.isDark ? '#2d2d37' : '#d1d5db'}`,
                            color: studioTheme.textPrimary,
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
                            gap: 7,
                            borderRadius: 10,
                            padding: '8px 16px',
                            minHeight: 36,
                            fontSize: 12.5,
                            fontWeight: 600,
                            background: studioTheme.isDark ? '#f4f4f5' : '#111827',
                            border: 'none',
                            color: studioTheme.isDark ? '#0b0b0d' : '#ffffff',
                            cursor: savingVoicePersona ? 'wait' : 'pointer',
                          }}
                        >
                          <span>{savingVoicePersona ? 'Saving…' : 'Save & Hear Live'}</span>
                        </button>
                      </div>
                    </div>
                  </section>
                )}

                {settingsTab === 'vault' && (
                  <>
                    {/* Multi-Chain Account Switcher (Isolated Sui, Solana, and Stellar BN254 Groth16 ZK rails) */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                        padding: 6,
                        borderRadius: 14,
                        background: 'rgba(14, 14, 14, 0.9)',
                        border: '1px solid rgba(255, 255, 255, 0.1)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        {(
                          [
                            { id: 'sui' as const, label: 'Sui', badge: `${allProfileBalances.length}` },
                            { id: 'solana' as const, label: 'Solana', badge: `${solanaVault.tokens.length}` },
                            { id: 'stellar' as const, label: 'Stellar', badge: `${stellarVault.tokens.length}` },
                          ] as const
                        ).map((chain) => {
                          const active = vaultChainTab === chain.id;
                          return (
                            <button
                              key={chain.id}
                              type="button"
                              onClick={() => {
                                setVaultChainTab(chain.id);
                                solanaVault.clearMessages();
                                stellarVault.clearMessages();
                              }}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 7,
                                padding: '7px 14px',
                                borderRadius: 10,
                                border: active
                                  ? '1px solid rgba(251, 52, 1, 0.72)'
                                  : '1px solid rgba(255, 255, 255, 0.08)',
                                background: active
                                  ? 'linear-gradient(135deg, rgba(251, 52, 1, 0.28) 0%, rgba(179, 35, 0, 0.24) 100%)'
                                  : 'transparent',
                                color: active ? '#fff1ec' : '#94a3b8',
                                fontSize: 12.5,
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              {chain.id === 'sui' ? (
                                <SuiLogo size={14} variant="brand" />
                              ) : chain.id === 'solana' ? (
                                <SolanaLogo width={13} variant="gradient" />
                              ) : (
                                <StellarLogo size={14} variant="brand" />
                              )}
                              <span>{chain.label}</span>
                              <span
                                style={{
                                  fontSize: 10.5,
                                  fontFamily: 'monospace',
                                  opacity: 0.78,
                                }}
                              >
                                ({chain.badge})
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      <CompactChainNetworkPill
                        chain={vaultChainTab}
                        suiNetwork={chainNetworks.sui}
                        solanaCluster={chainNetworks.solana}
                        stellarNetwork={chainNetworks.stellar || 'testnet'}
                        deployments={chainDeployments}
                        saving={savingChainNetwork === vaultChainTab}
                        onSelectSuiNetwork={(next) => void handleSwitchChainNetwork('sui', next)}
                        onSelectSolanaCluster={(next) => void handleSwitchChainNetwork('solana', next)}
                        onSelectStellarNetwork={(next) => void handleSwitchChainNetwork('stellar', next)}
                      />
                    </div>
                    {chainNetworkStatus && (
                      <div
                        role="status"
                        style={{
                          fontSize: 12,
                          lineHeight: 1.45,
                          color: studioTheme.isDark ? '#cbd5e1' : '#334155',
                          background: studioTheme.isDark
                            ? 'rgba(255, 255, 255, 0.04)'
                            : '#f8fafc',
                          border: `1px solid ${studioTheme.isDark ? 'rgba(255, 255, 255, 0.1)' : '#e2e8f0'}`,
                          borderRadius: 11,
                          padding: '9px 12px',
                        }}
                      >
                        {chainNetworkStatus}
                      </div>
                    )}

                    {vaultChainTab === 'solana' ? (
                      <>
                        {/* Solana Vault Balances (SOL + Solana USDC + SPL Tokens) */}
                        <div
                          style={{
                            background: 'rgba(14, 14, 14, 0.9)',
                            border: '1px solid rgba(255, 255, 255, 0.1)',
                            borderRadius: 20,
                            padding: isMobile ? 18 : 22,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 10,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                            <span style={{ fontSize: 15, fontWeight: 700, color: '#f5f5f5' }}>
                              Your Balances ({solanaVault.tokens.length})
                            </span>
                            <button
                              type="button"
                              disabled={solanaVault.loading}
                              onClick={() => void solanaVault.refreshSolVault()}
                              style={{
                                background: 'rgba(251, 52, 1, 0.14)',
                                border: '1px solid rgba(251, 52, 1, 0.42)',
                                color: '#ff8d69',
                                borderRadius: 8,
                                padding: '5px 11px',
                                fontSize: 11.5,
                                fontWeight: 600,
                                cursor: solanaVault.loading ? 'wait' : 'pointer',
                              }}
                            >
                              {solanaVault.loading ? 'Refreshing...' : '↻ Refresh'}
                            </button>
                          </div>

                          {!solanaVault.programConfigured && (
                            <div
                              role="status"
                              style={{
                                fontSize: 12,
                                lineHeight: 1.45,
                                color: '#94a3b8',
                                background: 'rgba(255, 255, 255, 0.04)',
                                border: '1px solid rgba(255, 255, 255, 0.1)',
                                borderRadius: 10,
                                padding: '9px 12px',
                              }}
                            >
                              Solana {formatSolanaClusterLabel(chainNetworks.solana)} is not available yet.
                              Switch back to an active network to manage your Solana vault.
                            </div>
                          )}

                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {solanaVault.tokens.map((tok) => {
                              const isNative = Boolean(tok.isNative);
                              const isSelected = selectedSolTokenMint === tok.mint;
                              const splPol = tok.splPolicy;
                              const rowCapText = isNative
                                ? solanaVault.provisioning
                                  ? 'Activating vault…'
                                  : solanaVault.paused
                                    ? 'Paused'
                                    : `Limit: ${solanaVault.dailyCapSol.toFixed(2)} SOL`
                                : splPol?.exists
                                  ? splPol.paused
                                    ? 'Paused'
                                    : `Limit: ${splPol.dailyCap.toFixed(2)} ${tok.symbol}`
                                  : 'Tap to set SPL limit';
                              return (
                                <button
                                  key={tok.mint}
                                  type="button"
                                  onClick={() => {
                                    setSelectedSolTokenMint(tok.mint);
                                    setSolCapMode('daily');
                                    solanaVault.clearMessages();
                                    if (isNative) {
                                      setSolBudgetDraft(solanaVault.dailyCapSol);
                                      setSolPerTxDraft(solanaVault.maxTxSol);
                                      setSolZkAmount('0.005');
                                    } else if (splPol?.exists) {
                                      setSolBudgetDraft(Math.max(0.01, splPol.dailyCap));
                                      setSolPerTxDraft(Math.max(0.01, splPol.maxTx));
                                      setSolZkAmount(tok.symbol === 'USDC' ? '1' : '0.1');
                                    } else {
                                      setSolBudgetDraft(tok.symbol === 'USDC' ? 25 : 10);
                                      setSolPerTxDraft(tok.symbol === 'USDC' ? 5 : 2);
                                      setSolZkAmount(tok.symbol === 'USDC' ? '1' : '0.1');
                                    }
                                  }}
                                  style={{
                                    width: '100%',
                                    textAlign: 'left',
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    gap: 10,
                                    background: isSelected
                                      ? 'rgba(251, 52, 1, 0.14)'
                                      : 'rgba(0, 0, 0, 0.32)',
                                    border: isSelected
                                      ? '1px solid rgba(251, 52, 1, 0.62)'
                                      : '1px solid rgba(255, 255, 255, 0.08)',
                                    borderRadius: 12,
                                    padding: '10px 14px',
                                    fontSize: 13,
                                    cursor: 'pointer',
                                  }}
                                >
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                                    <span style={{ fontWeight: 700, color: '#fff7ed' }}>{tok.symbol}</span>
                                    <span style={{ fontSize: 11.5, color: '#94a3b8' }}>{tok.name}</span>
                                    <span
                                      style={{
                                        fontSize: 10,
                                        fontFamily: 'monospace',
                                        fontWeight: 700,
                                        padding: '2px 7px',
                                        borderRadius: 999,
                                        background:
                                          isNative || splPol?.exists
                                            ? 'rgba(16, 185, 129, 0.15)'
                                            : 'rgba(148, 163, 184, 0.12)',
                                        border:
                                          isNative || splPol?.exists
                                            ? '1px solid rgba(52, 211, 153, 0.35)'
                                            : '1px solid rgba(148, 163, 184, 0.24)',
                                        color: isNative || splPol?.exists ? '#6ee7b7' : '#94a3b8',
                                      }}
                                    >
                                      {rowCapText}
                                    </span>
                                  </div>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <div style={{ textAlign: 'right' }}>
                                      <div style={{ fontFamily: 'monospace', fontWeight: 700, color: '#6ee7b7', fontSize: 13.5 }}>
                                        {isNative && solanaVault.provisioning ? '…' : tok.formattedBalance}
                                      </div>
                                      {tok.valueUsd !== null && (
                                        <div style={{ fontSize: 10, color: '#94a3b8' }}>
                                          ~${tok.valueUsd.toFixed(2)} USD{isNative ? ' (CoinGecko)' : ''}
                                        </div>
                                      )}
                                    </div>
                                    <span
                                      style={{
                                        fontSize: 11,
                                        color: isSelected ? '#ff5c2b' : '#64748b',
                                        fontWeight: 700,
                                      }}
                                    >
                                      {isSelected ? '●' : '›'}
                                    </span>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {(() => {
                          const activeSolToken =
                            solanaVault.tokens.find((t) => t.mint === selectedSolTokenMint) ||
                            solanaVault.tokens[0]!;
                          const isNativeSol = Boolean(activeSolToken?.isNative);
                          const activeSym = activeSolToken?.symbol || 'SOL';
                          const activeSplPol = activeSolToken?.splPolicy;
                          const activeDailyCap = isNativeSol
                            ? solanaVault.dailyCapSol
                            : Number(activeSplPol?.dailyCap ?? 0);
                          const activeMaxTx = isNativeSol
                            ? solanaVault.maxTxSol
                            : Number(activeSplPol?.maxTx ?? 0);
                          const activeSpentToday = isNativeSol
                            ? solanaVault.spentTodaySol
                            : Number(activeSplPol?.spentToday ?? 0);
                          const activeRemaining = isNativeSol
                            ? solanaVault.remainingDailySol
                            : Number(activeSplPol?.remainingDaily ?? 0);
                          const activePaused = isNativeSol
                            ? solanaVault.paused
                            : Boolean(solanaVault.paused || activeSplPol?.paused);
                          const activeHasPolicy = isNativeSol || Boolean(activeSplPol?.exists);
                          return (
                            <>
                              {/* Solana Spending Limit (SOL & Per-Mint SPL, Passkey + 0 Gas) */}
                              <div
                                style={{
                                  background: 'rgba(14, 14, 14, 0.9)',
                                  border: '1px solid rgba(255, 255, 255, 0.1)',
                                  borderRadius: 20,
                                  padding: isMobile ? 18 : 22,
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 12,
                                }}
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                  <span style={{ fontSize: 15, fontWeight: 700, color: '#f5f5f5' }}>
                                    Spending Limit ({activeSym})
                                  </span>
                                  <span
                                    style={{
                                      fontSize: 11,
                                      fontFamily: 'monospace',
                                      padding: '3px 10px',
                                      borderRadius: 999,
                                      background: activePaused
                                        ? 'rgba(244, 63, 94, 0.18)'
                                        : activeHasPolicy
                                          ? 'rgba(16, 185, 129, 0.16)'
                                          : 'rgba(148, 163, 184, 0.16)',
                                      border: activePaused
                                        ? '1px solid rgba(244, 63, 94, 0.4)'
                                        : activeHasPolicy
                                          ? '1px solid rgba(52, 211, 153, 0.35)'
                                          : '1px solid rgba(148, 163, 184, 0.3)',
                                      color: activePaused
                                        ? '#fda4af'
                                        : activeHasPolicy
                                          ? '#6ee7b7'
                                          : '#cbd5e1',
                                    }}
                                  >
                                    {activePaused
                                      ? `${activeSym} Paused`
                                      : activeHasPolicy
                                        ? `${activeRemaining.toFixed(2)} ${activeSym} left`
                                        : `No ${activeSym} limit set`}
                                  </span>
                                </div>

                                <div
                                  style={{
                                    display: 'flex',
                                    flexWrap: 'wrap',
                                    alignItems: 'center',
                                    gap: 6,
                                    padding: 6,
                                    borderRadius: 12,
                                    background: 'rgba(0, 0, 0, 0.3)',
                                    border: '1px solid rgba(255, 255, 255, 0.08)',
                                  }}
                                >
                                  {(
                                    [
                                      { id: 'daily' as const, label: `${activeSym} Daily` },
                                      { id: 'perTx' as const, label: `${activeSym} Per-Tx` },
                                    ] as const
                                  ).map((mode) => {
                                    const active = solCapMode === mode.id;
                                    return (
                                      <button
                                        key={mode.id}
                                        type="button"
                                        disabled={solanaVault.updatingPolicy}
                                        onClick={() => {
                                          setSolCapMode(mode.id);
                                          solanaVault.clearMessages();
                                        }}
                                        style={{
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 6,
                                          padding: '6px 12px',
                                          borderRadius: 999,
                                          fontSize: 11.5,
                                          fontWeight: 700,
                                          fontFamily: 'monospace',
                                          cursor: 'pointer',
                                          border: active
                                            ? '1px solid rgba(251, 52, 1, 0.72)'
                                            : '1px solid rgba(255, 255, 255, 0.12)',
                                          background: active
                                            ? 'linear-gradient(135deg, rgba(251, 52, 1, 0.28) 0%, rgba(179, 35, 0, 0.24) 100%)'
                                            : 'rgba(255, 255, 255, 0.05)',
                                          color: active ? '#fff1ec' : '#cbd5e1',
                                          boxShadow: active ? '0 0 12px rgba(251, 52, 1, 0.28)' : 'none',
                                        }}
                                      >
                                        <span
                                          style={{
                                            width: 6,
                                            height: 6,
                                            borderRadius: '50%',
                                            background: active ? '#fb3401' : '#64748b',
                                          }}
                                        />
                                        <span>{mode.label}</span>
                                      </button>
                                    );
                                  })}
                                </div>

                                <BudgetCalibrationFader
                                  value={solCapMode === 'daily' ? solBudgetDraft : solPerTxDraft}
                                  unitLabel={activeSym}
                                  hasDedicatedPolicy={activeHasPolicy}
                                  allowDecrease={true}
                                  currentCapSui={solCapMode === 'daily' ? activeDailyCap : activeMaxTx}
                                  amountSpentSui={solCapMode === 'daily' ? activeSpentToday : 0}
                                  remainingSui={solCapMode === 'daily' ? activeRemaining : activeMaxTx}
                                  vaultSuiBalance={Number(activeSolToken?.amount ?? 0)}
                                  disabled={solanaVault.updatingPolicy || solanaVault.provisioning}
                                  onChange={(nextVal) => {
                                    solanaVault.clearMessages();
                                    if (solCapMode === 'daily') {
                                      setSolBudgetDraft(nextVal);
                                      if (solPerTxDraft > nextVal) setSolPerTxDraft(nextVal);
                                    } else {
                                      setSolPerTxDraft(nextVal);
                                      if (solBudgetDraft < nextVal) setSolBudgetDraft(nextVal);
                                    }
                                  }}
                                />

                                {solanaVault.error && (
                                  <div
                                    style={{
                                      fontSize: 12,
                                      color: '#fda4af',
                                      background: 'rgba(244, 63, 94, 0.12)',
                                      border: '1px solid rgba(244, 63, 94, 0.35)',
                                      borderRadius: 10,
                                      padding: '8px 12px',
                                    }}
                                  >
                                    {solanaVault.error}
                                  </div>
                                )}

                                {solanaVault.success && (
                                  <div
                                    style={{
                                      fontSize: 12,
                                      color: '#6ee7b7',
                                      background: 'rgba(16, 185, 129, 0.14)',
                                      border: '1px solid rgba(52, 211, 153, 0.38)',
                                      borderRadius: 10,
                                      padding: '8px 12px',
                                      display: 'flex',
                                      justifyContent: 'space-between',
                                      alignItems: 'center',
                                      gap: 8,
                                      flexWrap: 'wrap',
                                    }}
                                  >
                                    <span>{solanaVault.success}</span>
                                    {solanaVault.lastTxUrl && (
                                      <a
                                        href={solanaVault.lastTxUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        style={{ color: '#6ee7b7', fontWeight: 700, textDecoration: 'underline' }}
                                      >
                                        Solana Explorer
                                      </a>
                                    )}
                                  </div>
                                )}

                                <button
                                  type="button"
                                  disabled={solanaVault.updatingPolicy || solanaVault.provisioning}
                                  onClick={() => {
                                    const nextDaily = Math.max(solBudgetDraft, solPerTxDraft);
                                    const nextPerTx = Math.min(solPerTxDraft, nextDaily);
                                    if (isNativeSol) {
                                      void solanaVault.updateSolPolicy({
                                        dailyCapSol: nextDaily,
                                        maxTxSol: nextPerTx,
                                      });
                                    } else if (activeSolToken) {
                                      void solanaVault.updateSplPolicy({
                                        mintAddress: activeSolToken.mint,
                                        symbol: activeSolToken.symbol,
                                        decimals: activeSolToken.decimals,
                                        dailyCapUi: nextDaily,
                                        maxTxUi: nextPerTx,
                                        paused: Boolean(activeSplPol?.paused),
                                      });
                                    }
                                  }}
                                  style={{
                                    width: '100%',
                                    background: '#d42b00',
                                    border: '1px solid #d42b00',
                                    color: '#ffffff',
                                    borderRadius: 12,
                                    padding: '11px 16px',
                                    fontSize: 13,
                                    fontWeight: 700,
                                    cursor: solanaVault.updatingPolicy ? 'wait' : 'pointer',
                                  }}
                                >
                                  {solanaVault.updatingPolicy
                                    ? `Updating ${activeSym} spending limit…`
                                    : `${activeHasPolicy ? 'Update' : 'Set'} ${activeSym} ${solCapMode === 'daily' ? 'Daily' : 'Per-Tx'} Limit to ${(solCapMode === 'daily' ? solBudgetDraft : solPerTxDraft).toFixed(2)} ${activeSym}`}
                                </button>
                              </div>

                              {/* Zero-Fee Autonomous Groth16 SOL & SPL Send */}
                              <div
                                style={{
                                  background: 'rgba(14, 14, 14, 0.9)',
                                  border: '1px solid rgba(255, 255, 255, 0.1)',
                                  borderRadius: 20,
                                  padding: isMobile ? 18 : 22,
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 10,
                                }}
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                  <span style={{ fontSize: 14, fontWeight: 700, color: '#f5f5f5' }}>
                                    Send {activeSym} (Zero-Fee ZK Proof)
                                  </span>
                                  <span style={{ fontSize: 11, fontFamily: 'monospace', color: '#94a3b8' }}>
                                    {solanaVault.txCount} ZK proofs verified
                                  </span>
                                </div>
                                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                  <input
                                    type="text"
                                    value={solZkRecipient}
                                    onChange={(e) => setSolZkRecipient(e.target.value)}
                                    placeholder="Recipient Solana base58 address"
                                    disabled={solanaVault.sendingZk}
                                    style={{
                                      flex: '1 1 210px',
                                      minWidth: 0,
                                      background: 'rgba(0, 0, 0, 0.4)',
                                      border: '1px solid rgba(255, 255, 255, 0.14)',
                                      borderRadius: 11,
                                      padding: '9px 12px',
                                      fontSize: 12,
                                      color: '#f8fafc',
                                      outline: 'none',
                                      fontFamily: 'monospace',
                                    }}
                                  />
                                  <input
                                    type="text"
                                    value={solZkAmount}
                                    onChange={(e) => setSolZkAmount(e.target.value)}
                                    placeholder={isNativeSol ? '0.005' : '1'}
                                    disabled={solanaVault.sendingZk}
                                    style={{
                                      width: 88,
                                      background: 'rgba(0, 0, 0, 0.4)',
                                      border: '1px solid rgba(255, 255, 255, 0.14)',
                                      borderRadius: 11,
                                      padding: '9px 12px',
                                      fontSize: 12.5,
                                      color: '#f8fafc',
                                      outline: 'none',
                                      fontFamily: 'monospace',
                                    }}
                                  />
                                  <button
                                    type="button"
                                    disabled={solanaVault.sendingZk || solanaVault.provisioning || activePaused}
                                    onClick={() => {
                                      if (isNativeSol) {
                                        void solanaVault.executeZkWithdraw(
                                          solZkRecipient,
                                          Number(solZkAmount || 0)
                                        );
                                      } else if (activeSolToken) {
                                        void solanaVault.executeZkWithdrawSpl({
                                          mintAddress: activeSolToken.mint,
                                          symbol: activeSolToken.symbol,
                                          decimals: activeSolToken.decimals,
                                          tokenProgramId: activeSolToken.tokenProgramId,
                                          recipientAddress: solZkRecipient,
                                          amountUi: Number(solZkAmount || 0),
                                        });
                                      }
                                    }}
                                    style={{
                                      padding: '9px 16px',
                                      borderRadius: 11,
                                      background: '#d42b00',
                                      border: '1px solid #d42b00',
                                      color: '#ffffff',
                                      fontSize: 12.5,
                                      fontWeight: 700,
                                      cursor: solanaVault.sendingZk ? 'wait' : 'pointer',
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    {solanaVault.sendingZk ? 'Proving & Sending…' : `Send ${activeSym} (0 Gas)`}
                                  </button>
                                </div>
                              </div>
                            </>
                          );
                        })()}

                        {/* Add Money & Kill-Switch (Solana) */}
                        <div
                          style={{
                            background: 'rgba(14, 14, 14, 0.9)',
                            border: '1px solid rgba(255, 255, 255, 0.1)',
                            borderRadius: 20,
                            padding: isMobile ? 18 : 22,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 10,
                          }}
                        >
                          <div style={{ fontSize: 14, fontWeight: 700, color: '#f5f5f5' }}>
                            Add Money to Your Solana Balance
                          </div>
                          <div style={{ fontSize: 12, color: 'rgba(255, 241, 236, 0.7)', lineHeight: 1.5 }}>
                            Send SOL, Solana USDC, or any SPL token to your non-custodial Solana ZK Vault:{' '}
                            <strong style={{ fontFamily: 'monospace' }}>
                              {solanaVault.treasuryPda
                                ? `${solanaVault.treasuryPda.slice(0, 8)}…${solanaVault.treasuryPda.slice(-6)}`
                                : 'Activating…'}
                            </strong>
                          </div>
                          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                            {solanaVault.treasuryPda && (
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard.writeText(solanaVault.treasuryPda!);
                                  setCopiedReceiptField(solanaVault.treasuryPda!);
                                  setTimeout(() => setCopiedReceiptField(''), 1500);
                                }}
                                style={{
                                  flex: 1,
                                  minWidth: 200,
                                  background: '#d42b00',
                                  border: '1px solid #d42b00',
                                  color: '#ffffff',
                                  borderRadius: 11,
                                  padding: '10px 14px',
                                  fontWeight: 700,
                                  fontSize: 12.5,
                                  cursor: 'pointer',
                                }}
                              >
                                {copiedReceiptField === solanaVault.treasuryPda
                                  ? '✓ Copied Solana Address'
                                  : 'Copy Solana Deposit Address'}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={solanaVault.updatingPolicy || solanaVault.provisioning}
                              onClick={() => void solanaVault.updateSolPolicy({ paused: !solanaVault.paused })}
                              style={{
                                background: solanaVault.paused
                                  ? 'rgba(16, 185, 129, 0.16)'
                                  : 'rgba(239, 68, 68, 0.14)',
                                border: solanaVault.paused
                                  ? '1px solid rgba(52, 211, 153, 0.4)'
                                  : '1px solid rgba(248, 113, 113, 0.4)',
                                color: solanaVault.paused ? '#6ee7b7' : '#fca5a5',
                                borderRadius: 11,
                                padding: '10px 14px',
                                fontWeight: 700,
                                fontSize: 12,
                                cursor: 'pointer',
                              }}
                            >
                              {solanaVault.paused ? 'Resume SOL Vault' : 'Pause SOL Vault'}
                            </button>
                            {solanaVault.explorerTreasuryUrl && (
                              <a
                                href={solanaVault.explorerTreasuryUrl}
                                target="_blank"
                                rel="noreferrer"
                                style={{ fontSize: 12, color: '#ff8d69', fontWeight: 600, textDecoration: 'underline' }}
                              >
                                Solana Explorer
                              </a>
                            )}
                          </div>
                        </div>

                        {/* Pre-Execution CoinGecko Price Guard (Editable 1.5% Default Spread + Guarded Swap) */}
                        <SolanaPriceGuardCard
                          userPublicKey={solanaVault.ownerAddress || null}
                          onAskCopilot={(prompt) => {
                            setComposerDraftInjection({ text: prompt, nonce: Date.now() });
                            navigateView('chat');
                          }}
                          isMobile={isMobile}
                        />
                      </>
                    ) : vaultChainTab === 'stellar' ? (
                      <>
                        {/* Stellar Soroban BN254 Groth16 ZK Vault Balances (XLM SAC + USDC SAC) */}
                        <div
                          style={{
                            background: 'rgba(14, 14, 14, 0.9)',
                            border: '1px solid rgba(255, 255, 255, 0.1)',
                            borderRadius: 20,
                            padding: isMobile ? 18 : 22,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 10,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <StellarLogo size={17} variant="brand" />
                              <span style={{ fontSize: 15, fontWeight: 700, color: '#f5f5f5' }}>
                                Your Stellar Balances ({stellarVault.tokens.length})
                              </span>
                            </div>
                            <button
                              type="button"
                              disabled={stellarVault.loading}
                              onClick={() => void stellarVault.refreshStellarVault()}
                              style={{
                                background: 'rgba(251, 52, 1, 0.14)',
                                border: '1px solid rgba(251, 52, 1, 0.42)',
                                color: '#ff8d69',
                                borderRadius: 8,
                                padding: '5px 11px',
                                fontSize: 11.5,
                                fontWeight: 600,
                                cursor: stellarVault.loading ? 'wait' : 'pointer',
                              }}
                            >
                              {stellarVault.loading ? 'Refreshing...' : '↻ Refresh'}
                            </button>
                          </div>

                          {!stellarVault.programConfigured && (
                            <div
                              role="status"
                              style={{
                                fontSize: 12,
                                lineHeight: 1.45,
                                color: '#94a3b8',
                                background: 'rgba(255, 255, 255, 0.04)',
                                border: '1px solid rgba(255, 255, 255, 0.1)',
                                borderRadius: 10,
                                padding: '9px 12px',
                              }}
                            >
                              Stellar {formatStellarNetworkLabel(chainNetworks.stellar || 'testnet')} is not available yet.
                              Switch back to Testnet to use your Soroban BN254 Groth16 ZK Vault.
                            </div>
                          )}

                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {stellarVault.tokens.map((tok) => {
                              const isNative = Boolean(tok.isNative);
                              const isSelected = selectedStellarTokenId === tok.contractId;
                              const tokPol = tok.tokenPolicy;
                              const rowCapText = isNative
                                ? stellarVault.provisioning
                                  ? 'Activating vault…'
                                  : stellarVault.paused
                                    ? 'Paused'
                                    : `Limit: ${stellarVault.dailyCapXlm.toFixed(2)} XLM`
                                : tokPol?.exists
                                  ? tokPol.paused
                                    ? 'Paused'
                                    : `Limit: ${tokPol.dailyCap.toFixed(2)} ${tok.symbol}`
                                  : 'Tap to set SAC limit';
                              return (
                                <button
                                  key={tok.contractId || tok.symbol}
                                  type="button"
                                  onClick={() => {
                                    setSelectedStellarTokenId(tok.contractId);
                                    setStellarCapMode('daily');
                                    stellarVault.clearMessages();
                                    if (isNative) {
                                      setStellarBudgetDraft(stellarVault.dailyCapXlm);
                                      setStellarPerTxDraft(stellarVault.maxTxXlm);
                                      setStellarZkAmount('1');
                                    } else if (tokPol?.exists) {
                                      setStellarBudgetDraft(Math.max(0.01, tokPol.dailyCap));
                                      setStellarPerTxDraft(Math.max(0.01, tokPol.maxTx));
                                      setStellarZkAmount('1');
                                    } else {
                                      setStellarBudgetDraft(25);
                                      setStellarPerTxDraft(5);
                                      setStellarZkAmount('1');
                                    }
                                  }}
                                  style={{
                                    width: '100%',
                                    textAlign: 'left',
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    gap: 10,
                                    background: isSelected
                                      ? 'rgba(251, 52, 1, 0.14)'
                                      : 'rgba(0, 0, 0, 0.32)',
                                    border: isSelected
                                      ? '1px solid rgba(251, 52, 1, 0.62)'
                                      : '1px solid rgba(255, 255, 255, 0.08)',
                                    borderRadius: 12,
                                    padding: '10px 14px',
                                    fontSize: 13,
                                    cursor: 'pointer',
                                  }}
                                >
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                                    <span style={{ fontWeight: 700, color: '#fff7ed' }}>{tok.symbol}</span>
                                    <span style={{ fontSize: 11.5, color: '#94a3b8' }}>{tok.name}</span>
                                    <span
                                      style={{
                                        fontSize: 10,
                                        fontFamily: 'monospace',
                                        fontWeight: 700,
                                        padding: '2px 7px',
                                        borderRadius: 999,
                                        background:
                                          isNative || tokPol?.exists
                                            ? 'rgba(16, 185, 129, 0.15)'
                                            : 'rgba(148, 163, 184, 0.12)',
                                        border:
                                          isNative || tokPol?.exists
                                            ? '1px solid rgba(52, 211, 153, 0.35)'
                                            : '1px solid rgba(148, 163, 184, 0.24)',
                                        color: isNative || tokPol?.exists ? '#6ee7b7' : '#94a3b8',
                                      }}
                                    >
                                      {rowCapText}
                                    </span>
                                  </div>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <div style={{ textAlign: 'right' }}>
                                      <div style={{ fontFamily: 'monospace', fontWeight: 700, color: '#6ee7b7', fontSize: 13.5 }}>
                                        {isNative && stellarVault.provisioning ? '…' : tok.formattedBalance}
                                      </div>
                                      {tok.valueUsd !== null && (
                                        <div style={{ fontSize: 10, color: '#94a3b8' }}>
                                          ~${tok.valueUsd.toFixed(2)} USD
                                        </div>
                                      )}
                                    </div>
                                    <span
                                      style={{
                                        fontSize: 11,
                                        color: isSelected ? '#ff5c2b' : '#64748b',
                                        fontWeight: 700,
                                      }}
                                    >
                                      {isSelected ? '●' : '›'}
                                    </span>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {(() => {
                          const activeToken =
                            stellarVault.tokens.find((t) => t.contractId === selectedStellarTokenId) ||
                            stellarVault.tokens[0]!;
                          const isNativeXlm = Boolean(activeToken?.isNative);
                          const activeSym = activeToken?.symbol || 'XLM';
                          const activePol = activeToken?.tokenPolicy;
                          const activeDailyCap = isNativeXlm
                            ? stellarVault.dailyCapXlm
                            : Number(activePol?.dailyCap ?? 0);
                          const activeMaxTx = isNativeXlm
                            ? stellarVault.maxTxXlm
                            : Number(activePol?.maxTx ?? 0);
                          const activeSpentToday = isNativeXlm
                            ? stellarVault.spentTodayXlm
                            : Number(activePol?.spentToday ?? 0);
                          const activeRemaining = isNativeXlm
                            ? stellarVault.remainingDailyXlm
                            : Number(activePol?.remainingDaily ?? 0);
                          const activePaused = isNativeXlm
                            ? stellarVault.paused
                            : Boolean(stellarVault.paused || activePol?.paused);
                          const activeHasPolicy = isNativeXlm || Boolean(activePol?.exists);
                          return (
                            <>
                              {/* Stellar Spending Limit (XLM & SAC, Passkey + 0-Gas Fee-Bump) */}
                              <div
                                style={{
                                  background: 'rgba(14, 14, 14, 0.9)',
                                  border: '1px solid rgba(255, 255, 255, 0.1)',
                                  borderRadius: 20,
                                  padding: isMobile ? 18 : 22,
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 12,
                                }}
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                  <span style={{ fontSize: 15, fontWeight: 700, color: '#f5f5f5' }}>
                                    Spending Limit ({activeSym})
                                  </span>
                                  <span
                                    style={{
                                      fontSize: 11,
                                      fontFamily: 'monospace',
                                      padding: '3px 10px',
                                      borderRadius: 999,
                                      background: activePaused
                                        ? 'rgba(244, 63, 94, 0.18)'
                                        : activeHasPolicy
                                          ? 'rgba(16, 185, 129, 0.16)'
                                          : 'rgba(148, 163, 184, 0.16)',
                                      border: activePaused
                                        ? '1px solid rgba(244, 63, 94, 0.4)'
                                        : activeHasPolicy
                                          ? '1px solid rgba(52, 211, 153, 0.35)'
                                          : '1px solid rgba(148, 163, 184, 0.3)',
                                      color: activePaused
                                        ? '#fda4af'
                                        : activeHasPolicy
                                          ? '#6ee7b7'
                                          : '#cbd5e1',
                                    }}
                                  >
                                    {activePaused
                                      ? `${activeSym} Paused`
                                      : activeHasPolicy
                                        ? `${activeRemaining.toFixed(2)} ${activeSym} left`
                                        : `No ${activeSym} limit set`}
                                  </span>
                                </div>

                                <div
                                  style={{
                                    display: 'flex',
                                    flexWrap: 'wrap',
                                    alignItems: 'center',
                                    gap: 6,
                                    padding: 6,
                                    borderRadius: 12,
                                    background: 'rgba(0, 0, 0, 0.3)',
                                    border: '1px solid rgba(255, 255, 255, 0.08)',
                                  }}
                                >
                                  {(
                                    [
                                      { id: 'daily' as const, label: `${activeSym} Daily` },
                                      { id: 'perTx' as const, label: `${activeSym} Per-Tx` },
                                    ] as const
                                  ).map((mode) => {
                                    const active = stellarCapMode === mode.id;
                                    return (
                                      <button
                                        key={mode.id}
                                        type="button"
                                        disabled={stellarVault.updatingPolicy}
                                        onClick={() => {
                                          setStellarCapMode(mode.id);
                                          stellarVault.clearMessages();
                                        }}
                                        style={{
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 6,
                                          padding: '6px 12px',
                                          borderRadius: 999,
                                          fontSize: 11.5,
                                          fontWeight: 700,
                                          fontFamily: 'monospace',
                                          cursor: 'pointer',
                                          border: active
                                            ? '1px solid rgba(251, 52, 1, 0.72)'
                                            : '1px solid rgba(255, 255, 255, 0.12)',
                                          background: active
                                            ? 'linear-gradient(135deg, rgba(251, 52, 1, 0.28) 0%, rgba(179, 35, 0, 0.24) 100%)'
                                            : 'rgba(255, 255, 255, 0.05)',
                                          color: active ? '#fff1ec' : '#cbd5e1',
                                          boxShadow: active ? '0 0 12px rgba(251, 52, 1, 0.28)' : 'none',
                                        }}
                                      >
                                        <span
                                          style={{
                                            width: 6,
                                            height: 6,
                                            borderRadius: '50%',
                                            background: active ? '#fb3401' : '#64748b',
                                          }}
                                        />
                                        <span>{mode.label}</span>
                                      </button>
                                    );
                                  })}
                                </div>

                                <BudgetCalibrationFader
                                  value={
                                    stellarCapMode === 'daily'
                                      ? stellarBudgetDraft
                                      : stellarPerTxDraft
                                  }
                                  unitLabel={activeSym}
                                  hasDedicatedPolicy={activeHasPolicy}
                                  allowDecrease={true}
                                  currentCapSui={
                                    stellarCapMode === 'daily' ? activeDailyCap : activeMaxTx
                                  }
                                  amountSpentSui={
                                    stellarCapMode === 'daily' ? activeSpentToday : 0
                                  }
                                  remainingSui={
                                    stellarCapMode === 'daily' ? activeRemaining : activeMaxTx
                                  }
                                  vaultSuiBalance={Number(activeToken?.amount ?? 0)}
                                  disabled={stellarVault.updatingPolicy || stellarVault.provisioning}
                                  onChange={(nextVal) => {
                                    stellarVault.clearMessages();
                                    if (stellarCapMode === 'daily') {
                                      setStellarBudgetDraft(nextVal);
                                      if (stellarPerTxDraft > nextVal) setStellarPerTxDraft(nextVal);
                                    } else {
                                      setStellarPerTxDraft(nextVal);
                                      if (stellarBudgetDraft < nextVal) setStellarBudgetDraft(nextVal);
                                    }
                                  }}
                                />

                                {stellarVault.error && (
                                  <div
                                    style={{
                                      fontSize: 12,
                                      color: '#fda4af',
                                      background: 'rgba(244, 63, 94, 0.12)',
                                      border: '1px solid rgba(244, 63, 94, 0.35)',
                                      borderRadius: 10,
                                      padding: '8px 12px',
                                    }}
                                  >
                                    {stellarVault.error}
                                  </div>
                                )}

                                {stellarVault.success && (
                                  <div
                                    style={{
                                      fontSize: 12,
                                      color: '#6ee7b7',
                                      background: 'rgba(16, 185, 129, 0.14)',
                                      border: '1px solid rgba(52, 211, 153, 0.38)',
                                      borderRadius: 10,
                                      padding: '8px 12px',
                                      display: 'flex',
                                      justifyContent: 'space-between',
                                      alignItems: 'center',
                                      gap: 8,
                                      flexWrap: 'wrap',
                                    }}
                                  >
                                    <span>{stellarVault.success}</span>
                                    {stellarVault.lastTxUrl && (
                                      <a
                                        href={stellarVault.lastTxUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        style={{ color: '#6ee7b7', fontWeight: 700, textDecoration: 'underline' }}
                                      >
                                        Stellar Expert ↗
                                      </a>
                                    )}
                                  </div>
                                )}

                                <button
                                  type="button"
                                  disabled={stellarVault.updatingPolicy || stellarVault.provisioning}
                                  onClick={() => {
                                    const nextDaily = Math.max(stellarBudgetDraft, stellarPerTxDraft);
                                    const nextPerTx = Math.min(stellarPerTxDraft, nextDaily);
                                    if (isNativeXlm) {
                                      void stellarVault.updateXlmPolicy({
                                        dailyCapXlm: nextDaily,
                                        maxTxXlm: nextPerTx,
                                      });
                                    } else if (activeToken) {
                                      void stellarVault.updateTokenPolicy({
                                        tokenContractId: activeToken.contractId,
                                        symbol: activeToken.symbol,
                                        decimals: activeToken.decimals,
                                        dailyCapUi: nextDaily,
                                        maxTxUi: nextPerTx,
                                        paused: Boolean(activePol?.paused),
                                      });
                                    }
                                  }}
                                  style={{
                                    width: '100%',
                                    background: '#d42b00',
                                    border: '1px solid #d42b00',
                                    color: '#ffffff',
                                    borderRadius: 12,
                                    padding: '11px 16px',
                                    fontSize: 13,
                                    fontWeight: 700,
                                    cursor: stellarVault.updatingPolicy ? 'wait' : 'pointer',
                                  }}
                                >
                                  {stellarVault.updatingPolicy
                                    ? `Updating ${activeSym} spending limit…`
                                    : `${activeHasPolicy ? 'Update' : 'Set'} ${activeSym} ${stellarCapMode === 'daily' ? 'Daily' : 'Per-Tx'} Limit to ${(stellarCapMode === 'daily' ? stellarBudgetDraft : stellarPerTxDraft).toFixed(2)} ${activeSym} (0 Gas)`}
                                </button>
                              </div>

                              {/* Zero-Fee Autonomous Soroban BN254 Groth16 Send */}
                              <div
                                style={{
                                  background: 'rgba(14, 14, 14, 0.9)',
                                  border: '1px solid rgba(255, 255, 255, 0.1)',
                                  borderRadius: 20,
                                  padding: isMobile ? 18 : 22,
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 10,
                                }}
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                  <span style={{ fontSize: 14, fontWeight: 700, color: '#f5f5f5' }}>
                                    Send {activeSym} (Soroban BN254 Groth16 Proof)
                                  </span>
                                  <span style={{ fontSize: 11, fontFamily: 'monospace', color: '#94a3b8' }}>
                                    {stellarVault.txCount} ZK proofs verified · domain=3
                                  </span>
                                </div>
                                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                  <input
                                    type="text"
                                    value={stellarZkRecipient}
                                    onChange={(e) => setStellarZkRecipient(e.target.value)}
                                    placeholder="Recipient Stellar address (G... or C...)"
                                    disabled={stellarVault.sendingZk}
                                    style={{
                                      flex: '1 1 210px',
                                      minWidth: 0,
                                      background: 'rgba(0, 0, 0, 0.4)',
                                      border: '1px solid rgba(255, 255, 255, 0.14)',
                                      borderRadius: 11,
                                      padding: '9px 12px',
                                      fontSize: 12,
                                      color: '#f8fafc',
                                      outline: 'none',
                                      fontFamily: 'monospace',
                                    }}
                                  />
                                  <input
                                    type="text"
                                    value={stellarZkAmount}
                                    onChange={(e) => setStellarZkAmount(e.target.value)}
                                    placeholder="1"
                                    disabled={stellarVault.sendingZk}
                                    style={{
                                      width: 88,
                                      background: 'rgba(0, 0, 0, 0.4)',
                                      border: '1px solid rgba(255, 255, 255, 0.14)',
                                      borderRadius: 11,
                                      padding: '9px 12px',
                                      fontSize: 12.5,
                                      color: '#f8fafc',
                                      outline: 'none',
                                      fontFamily: 'monospace',
                                    }}
                                  />
                                  <button
                                    type="button"
                                    disabled={
                                      stellarVault.sendingZk ||
                                      stellarVault.provisioning ||
                                      activePaused ||
                                      !activeToken?.contractId
                                    }
                                    onClick={() => {
                                      if (!activeToken?.contractId) return;
                                      void stellarVault.executeZkWithdraw({
                                        tokenContractId: activeToken.contractId,
                                        symbol: activeToken.symbol,
                                        decimals: activeToken.decimals,
                                        recipientAddress: stellarZkRecipient,
                                        amountUi: Number(stellarZkAmount || 0),
                                      });
                                    }}
                                    style={{
                                      padding: '9px 16px',
                                      borderRadius: 11,
                                      background: '#d42b00',
                                      border: '1px solid #d42b00',
                                      color: '#ffffff',
                                      fontSize: 12.5,
                                      fontWeight: 700,
                                      cursor: stellarVault.sendingZk ? 'wait' : 'pointer',
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    {stellarVault.sendingZk
                                      ? 'Proving & Sending…'
                                      : `Send ${activeSym} (0 Gas)`}
                                  </button>
                                </div>
                              </div>
                            </>
                          );
                        })()}

                        {/* Add Money, Testnet Faucet & Emergency Kill-Switch (Stellar) */}
                        <div
                          style={{
                            background: 'rgba(14, 14, 14, 0.9)',
                            border: '1px solid rgba(255, 255, 255, 0.1)',
                            borderRadius: 20,
                            padding: isMobile ? 18 : 22,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 10,
                          }}
                        >
                          <div style={{ fontSize: 14, fontWeight: 700, color: '#f5f5f5' }}>
                            Add Money to Your Stellar ZK Vault
                          </div>
                          <div style={{ fontSize: 12, color: 'rgba(255, 241, 236, 0.7)', lineHeight: 1.5 }}>
                            Send XLM (SAC), Stellar USDC (SAC), or any SEP-41 token directly to your isolated non-custodial Soroban ZK Vault:{' '}
                            <strong style={{ fontFamily: 'monospace' }}>
                              {stellarVault.vaultContractId
                                ? `${stellarVault.vaultContractId.slice(0, 8)}…${stellarVault.vaultContractId.slice(-6)}`
                                : 'Activating…'}
                            </strong>
                          </div>
                          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                            {stellarVault.vaultContractId && (
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard.writeText(stellarVault.vaultContractId!);
                                  setCopiedReceiptField(stellarVault.vaultContractId!);
                                  setTimeout(() => setCopiedReceiptField(''), 1500);
                                }}
                                style={{
                                  flex: 1,
                                  minWidth: 190,
                                  background: '#d42b00',
                                  border: '1px solid #d42b00',
                                  color: '#ffffff',
                                  borderRadius: 11,
                                  padding: '10px 14px',
                                  fontWeight: 700,
                                  fontSize: 12.5,
                                  cursor: 'pointer',
                                }}
                              >
                                {copiedReceiptField === stellarVault.vaultContractId
                                  ? '✓ Copied Stellar Vault Address'
                                  : 'Copy Stellar Vault Address'}
                              </button>
                            )}
                            {(chainNetworks.stellar || 'testnet') === 'testnet' && (
                              <button
                                type="button"
                                disabled={stellarVault.fundingFaucet || stellarVault.provisioning}
                                onClick={() => void stellarVault.requestTestnetFaucet()}
                                style={{
                                  background: 'rgba(56, 189, 248, 0.14)',
                                  border: '1px solid rgba(56, 189, 248, 0.38)',
                                  color: '#7dd3fc',
                                  borderRadius: 11,
                                  padding: '10px 14px',
                                  fontWeight: 700,
                                  fontSize: 12,
                                  cursor: stellarVault.fundingFaucet ? 'wait' : 'pointer',
                                }}
                              >
                                {stellarVault.fundingFaucet ? 'Funding XLM…' : '+25 Testnet XLM'}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={stellarVault.updatingPolicy || stellarVault.provisioning}
                              onClick={() =>
                                void stellarVault.updateXlmPolicy({ paused: !stellarVault.paused })
                              }
                              style={{
                                background: stellarVault.paused
                                  ? 'rgba(16, 185, 129, 0.16)'
                                  : 'rgba(239, 68, 68, 0.14)',
                                border: stellarVault.paused
                                  ? '1px solid rgba(52, 211, 153, 0.4)'
                                  : '1px solid rgba(248, 113, 113, 0.4)',
                                color: stellarVault.paused ? '#6ee7b7' : '#fca5a5',
                                borderRadius: 11,
                                padding: '10px 14px',
                                fontWeight: 700,
                                fontSize: 12,
                                cursor: 'pointer',
                              }}
                            >
                              {stellarVault.paused ? 'Resume XLM Vault' : 'Pause XLM Vault'}
                            </button>
                            {stellarVault.explorerVaultUrl && (
                              <a
                                href={stellarVault.explorerVaultUrl}
                                target="_blank"
                                rel="noreferrer"
                                style={{ fontSize: 12, color: '#ff8d69', fontWeight: 600, textDecoration: 'underline' }}
                              >
                                Stellar Expert ↗
                              </a>
                            )}
                          </div>
                        </div>
                      </>
                    ) : (
                      <>
                    {/* All Sui Vault Balances */}
                    <div
                      style={{
                        background: 'rgba(14, 14, 14, 0.9)',
                        border: '1px solid rgba(255, 255, 255, 0.1)',
                        borderRadius: 20,
                        padding: isMobile ? 18 : 22,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 15, fontWeight: 700, color: '#f5f5f5' }}>
                          Your Balances ({allProfileBalances.length})
                        </span>
                        <button
                          type="button"
                          disabled={profileHoldingsLoading}
                          onClick={() => void refreshProfileVaultData()}
                          style={{
                            background: 'rgba(251, 52, 1, 0.14)',
                            border: '1px solid rgba(251, 52, 1, 0.42)',
                            color: '#ff8d69',
                            borderRadius: 8,
                            padding: '5px 11px',
                            fontSize: 11.5,
                            fontWeight: 600,
                            cursor: profileHoldingsLoading ? 'wait' : 'pointer',
                          }}
                        >
                          {profileHoldingsLoading ? 'Refreshing...' : '↻ Refresh'}
                        </button>
                      </div>
                      {chainDeployments?.sui?.[chainNetworks.sui] &&
                        !chainDeployments.sui[chainNetworks.sui].configured && (
                          <div
                            role="status"
                            style={{
                              fontSize: 12,
                              lineHeight: 1.45,
                              color: studioTheme.isDark ? '#94a3b8' : '#475569',
                              background: studioTheme.isDark
                                ? 'rgba(255, 255, 255, 0.04)'
                                : '#f8fafc',
                              border: `1px solid ${studioTheme.isDark ? 'rgba(255, 255, 255, 0.1)' : '#e2e8f0'}`,
                              borderRadius: 10,
                              padding: '9px 12px',
                            }}
                          >
                            Sui {formatSuiNetworkLabel(chainNetworks.sui)} is not available yet. Switch back to
                            an active network to manage your Sui vault.
                          </div>
                        )}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {profileHoldingsLoading && (profileHoldings.length === 0 || isSuiNonDefaultNetwork) ? (
                          <div
                            role="status"
                            aria-label="Loading vault balances"
                            style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                          >
                            {[0, 1].map((row) => (
                              <div
                                key={row}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 12,
                                  padding: '12px 14px',
                                  borderRadius: 12,
                                  border: '1px solid var(--iw-border, #e5e7eb)',
                                }}
                              >
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                  <div className="iw-shimmer" style={{ width: 42, height: 14, borderRadius: 6 }} />
                                  <div className="iw-shimmer" style={{ width: row === 0 ? 78 : 64, height: 11, borderRadius: 6 }} />
                                </div>
                                <div className="iw-shimmer" style={{ width: 86, height: 14, borderRadius: 6 }} />
                              </div>
                            ))}
                          </div>
                        ) : (
                        allProfileBalances.map((bal) => {
                          const hasIncoming = (() => {
                            try {
                              return BigInt(bal.receivingRaw || '0') > 0n;
                            } catch {
                              return false;
                            }
                          })();
                          const k = normalizeCoinTypeKey(bal.coinType);
                          const isRowSui = k === normalizeCoinTypeKey(PROFILE_SUI_COIN_TYPE);
                          const isRowSelected =
                            k === normalizeCoinTypeKey(selectedPolicyCoin?.coinType);
                          const rowCoinPolicy = isRowSui ? null : coinPolicyByKey.get(k);
                          const rowCapText = isSuiNonDefaultNetwork
                            ? `${formatSuiNetworkLabel(chainNetworks.sui)} · Read-only`
                            : isRowSui
                            ? `Limit: ${formatBudgetCoinNum(Number(activePolicyInfo?.budgetCapSui ?? 0.5))} SUI`
                            : rowCoinPolicy
                            ? `Limit: ${formatBudgetCoinNum(rowCoinPolicy.budgetCapHuman)} ${bal.symbol}`
                            : 'Standard limit';
                          return (
                            <button
                              key={bal.coinType}
                              type="button"
                              onClick={() => handleSelectPolicyCoin(bal.coinType)}
                              title={`Select ${bal.symbol} to adjust spending limit`}
                              style={{
                                width: '100%',
                                textAlign: 'left',
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: 10,
                                background: isRowSelected
                                  ? 'rgba(251, 52, 1, 0.14)'
                                  : 'rgba(0, 0, 0, 0.32)',
                                border: isRowSelected
                                  ? '1px solid rgba(251, 52, 1, 0.62)'
                                  : '1px solid rgba(255, 255, 255, 0.08)',
                                borderRadius: 12,
                                padding: '10px 14px',
                                fontSize: 13,
                                cursor: 'pointer',
                                transition: 'border-color 0.15s ease, background 0.15s ease',
                              }}
                            >
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                                  <span style={{ fontWeight: 700, color: '#fff7ed' }}>{bal.symbol}</span>
                                  <span style={{ fontSize: 11.5, color: '#94a3b8' }}>{bal.name}</span>
                                  <span
                                    style={{
                                      fontSize: 10,
                                      fontFamily: 'monospace',
                                      fontWeight: 700,
                                      padding: '2px 7px',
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
                                        fontSize: 10,
                                        fontWeight: 700,
                                        padding: '2px 7px',
                                        borderRadius: 999,
                                        background: 'rgba(251, 52, 1, 0.18)',
                                        border: '1px solid rgba(251, 52, 1, 0.45)',
                                        color: '#ffddd1',
                                      }}
                                    >
                                      Incoming
                                    </span>
                                  )}
                                </div>
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span style={{ fontFamily: 'monospace', fontWeight: 700, color: '#6ee7b7', fontSize: 13.5 }}>
                                  {bal.formattedBalance}
                                </span>
                                <span
                                  style={{
                                    fontSize: 11,
                                    color: isRowSelected ? '#ff5c2b' : '#64748b',
                                    fontWeight: 700,
                                  }}
                                >
                                  {isRowSelected ? '●' : '›'}
                                </span>
                              </div>
                            </button>
                          );
                        })
                        )}
                      </div>
                    </div>

                    {/* Sui Spending Budget Calibration (Passkey Signed) */}
                    {isSuiNonDefaultNetwork ? (
                      <div
                        style={{
                          background: 'rgba(14, 14, 14, 0.9)',
                          border: '1px solid rgba(255, 255, 255, 0.1)',
                          borderRadius: 20,
                          padding: isMobile ? 18 : 22,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 10,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 15, fontWeight: 700, color: '#f5f5f5' }}>
                            Spending Limit ({formatSuiNetworkLabel(chainNetworks.sui)})
                          </span>
                          <span
                            style={{
                              fontSize: 11,
                              fontFamily: 'monospace',
                              padding: '3px 10px',
                              borderRadius: 999,
                              background: 'rgba(245, 158, 11, 0.14)',
                              border: '1px solid rgba(245, 158, 11, 0.35)',
                              color: '#fbbf24',
                            }}
                          >
                            No Vault on {formatSuiNetworkLabel(chainNetworks.sui)}
                          </span>
                        </div>
                        <p style={{ fontSize: 12.5, color: '#94a3b8', margin: 0, lineHeight: 1.5 }}>
                          Your Passkey-governed iWallet Vault is currently deployed on{' '}
                          <strong style={{ color: '#e2e8f0' }}>
                            Sui {formatSuiNetworkLabel(suiServerDefaultNetwork)}
                          </strong>
                          . Balances above reflect your live {formatSuiNetworkLabel(chainNetworks.sui)} address
                          strictly isolated from {formatSuiNetworkLabel(suiServerDefaultNetwork)}.
                        </p>
                        <div>
                          <button
                            type="button"
                            onClick={() => void handleSwitchChainNetwork('sui', suiServerDefaultNetwork)}
                            style={{
                              padding: '7px 14px',
                              borderRadius: 10,
                              border: '1px solid rgba(251, 52, 1, 0.45)',
                              background: 'rgba(251, 52, 1, 0.14)',
                              color: '#ffb9a1',
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            Switch back to Sui {formatSuiNetworkLabel(suiServerDefaultNetwork)}
                          </button>
                        </div>
                      </div>
                    ) : (
                    <div
                      style={{
                        background: 'rgba(14, 14, 14, 0.9)',
                        border: '1px solid rgba(255, 255, 255, 0.1)',
                        borderRadius: 20,
                        padding: isMobile ? 18 : 22,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 12,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 15, fontWeight: 700, color: '#f5f5f5' }}>
                          Spending Limit
                        </span>
                        <span
                          style={{
                            fontSize: 11,
                            fontFamily: 'monospace',
                            padding: '3px 10px',
                            borderRadius: 999,
                            background: isPolicyExpired
                              ? 'rgba(244, 63, 94, 0.18)'
                              : hasSelectedCoinDedicatedPolicy
                              ? 'rgba(16, 185, 129, 0.16)'
                              : 'rgba(251, 52, 1, 0.16)',
                            border: isPolicyExpired
                              ? '1px solid rgba(244, 63, 94, 0.4)'
                              : hasSelectedCoinDedicatedPolicy
                              ? '1px solid rgba(52, 211, 153, 0.35)'
                              : '1px solid rgba(251, 52, 1, 0.42)',
                            color: isPolicyExpired
                              ? '#fda4af'
                              : hasSelectedCoinDedicatedPolicy
                              ? '#6ee7b7'
                              : '#ffb9a1',
                          }}
                        >
                          {isPolicyExpired
                            ? `${selectedPolicyCoin?.symbol || 'Coin'} Limit Expired`
                            : hasSelectedCoinDedicatedPolicy
                            ? `${formatBudgetCoinNum(currentPolicyRemainingSui)} ${selectedPolicyCoin?.symbol || 'SUI'} left`
                            : 'Standard Limit'}
                        </span>
                      </div>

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
                              padding: 6,
                              borderRadius: 12,
                              background: 'rgba(0, 0, 0, 0.3)',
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
                                    padding: '6px 12px',
                                    borderRadius: 999,
                                    fontSize: 11.5,
                                    fontWeight: 700,
                                    fontFamily: 'monospace',
                                    cursor: applyingPolicyBudget ? 'wait' : 'pointer',
                                    border: isActive
                                      ? '1px solid rgba(251, 52, 1, 0.72)'
                                      : coin.hasDedicatedPolicy
                                      ? '1px solid rgba(255, 141, 105, 0.32)'
                                      : '1px solid rgba(255, 255, 255, 0.12)',
                                    background: isActive
                                      ? 'linear-gradient(135deg, rgba(251, 52, 1, 0.28) 0%, rgba(179, 35, 0, 0.24) 100%)'
                                      : 'rgba(255, 255, 255, 0.05)',
                                    color: isActive ? '#fff1ec' : '#cbd5e1',
                                    boxShadow: isActive ? '0 0 12px rgba(251, 52, 1, 0.28)' : 'none',
                                    transition: 'all 0.15s ease',
                                  }}
                                >
                                  <span
                                    style={{
                                      width: 6,
                                      height: 6,
                                      borderRadius: '50%',
                                      background: isActive
                                        ? '#fb3401'
                                        : coin.hasDedicatedPolicy
                                        ? '#ff8d69'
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
                                  padding: '6px 11px',
                                  borderRadius: 999,
                                  fontSize: 11.5,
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
                            fontSize: 12,
                            color: '#fda4af',
                            background: 'rgba(244, 63, 94, 0.12)',
                            border: '1px solid rgba(244, 63, 94, 0.35)',
                            borderRadius: 10,
                            padding: '8px 12px',
                          }}
                        >
                          {policyBudgetError}
                        </div>
                      )}

                      {policyBudgetSuccess && (
                        <div
                          style={{
                            fontSize: 12,
                            color: '#6ee7b7',
                            background: 'rgba(16, 185, 129, 0.14)',
                            border: '1px solid rgba(52, 211, 153, 0.38)',
                            borderRadius: 10,
                            padding: '8px 12px',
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
                            ? '#d42b00'
                            : 'rgba(255, 255, 255, 0.08)',
                          border: canSubmitPolicyBudget ? '1px solid #d42b00' : 'none',
                          color: canSubmitPolicyBudget ? '#ffffff' : '#94a3b8',
                          borderRadius: 12,
                          padding: '11px 16px',
                          fontSize: 13,
                          fontWeight: 700,
                          cursor: applyingPolicyBudget
                            ? 'wait'
                            : canSubmitPolicyBudget
                            ? 'pointer'
                            : 'not-allowed',
                        }}
                      >
                        {applyingPolicyBudget
                          ? 'Updating spending limit…'
                          : !authSession.passkeyPublicKey
                          ? 'Verify your device first to update limit'
                          : canSubmitPolicyBudget
                          ? `Update ${selectedPolicyCoin?.symbol || 'SUI'} Limit to ${formatBudgetCoinNum(
                              clampBudgetIncrease(
                                budgetDraftSui,
                                budgetCalibrationScale.floorSui,
                                budgetCalibrationScale.maxSui
                              )
                            )} ${selectedPolicyCoin?.symbol || 'SUI'}`
                          : preparingPolicyBudget
                          ? 'Preparing update…'
                          : `Slide the bar up to raise your ${selectedPolicyCoin?.symbol || 'SUI'} limit`}
                      </button>
                    </div>
                    )}

                    {/* V8 On-Chain Beneficiaries / Trusted Allowlist (No Passkey Required for Future Sends) */}
                    {!isSuiNonDefaultNetwork && authSession.iwalletIdentityId && (
                      <div
                        id="iw-beneficiaries-section"
                        style={{
                          background: 'rgba(14, 14, 14, 0.9)',
                          border: '1px solid rgba(52, 211, 153, 0.22)',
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
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <span style={{ fontSize: 15, fontWeight: 700, color: '#f5f5f5' }}>
                              Beneficiaries (Trusted Allowlist)
                            </span>
                            <span style={{ fontSize: 11.5, color: '#94a3b8', lineHeight: 1.4 }}>
                              On-chain cap-exempt recipients: your AI executes transfers of any size
                              to these addresses via ZK proof with zero Passkey prompts.
                            </span>
                          </div>
                          <span
                            style={{
                              fontSize: 11,
                              fontFamily: 'monospace',
                              padding: '3px 10px',
                              borderRadius: 999,
                              background: 'rgba(16, 185, 129, 0.16)',
                              border: '1px solid rgba(52, 211, 153, 0.35)',
                              color: '#6ee7b7',
                            }}
                          >
                            {trustedRecipients.filter((r) => !r.isExpired).length} trusted
                          </span>
                        </div>

                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          <input
                            type="text"
                            value={newTrustedRecipientInput}
                            onChange={(e) => setNewTrustedRecipientInput(e.target.value)}
                            placeholder="0x... address, @username, or name.sui"
                            disabled={trustedAllowlistBusy}
                            style={{
                              flex: '1 1 210px',
                              minWidth: 0,
                              background: 'rgba(0, 0, 0, 0.4)',
                              border: '1px solid rgba(255, 255, 255, 0.14)',
                              borderRadius: 11,
                              padding: '9px 12px',
                              fontSize: 12.5,
                              color: '#f8fafc',
                              outline: 'none',
                              fontFamily: 'monospace',
                            }}
                          />
                          <button
                            type="button"
                            disabled={
                              trustedAllowlistBusy ||
                              !newTrustedRecipientInput.trim() ||
                              !authSession.passkeyPublicKey
                            }
                            onClick={() =>
                              void handleProfileTrustedRecipientAction('add', newTrustedRecipientInput)
                            }
                            style={{
                              padding: '9px 15px',
                              borderRadius: 11,
                              background:
                                !trustedAllowlistBusy &&
                                newTrustedRecipientInput.trim() &&
                                authSession.passkeyPublicKey
                                  ? '#059669'
                                  : 'rgba(255, 255, 255, 0.08)',
                              border: '1px solid rgba(52, 211, 153, 0.42)',
                              color: '#ffffff',
                              fontSize: 12.5,
                              fontWeight: 700,
                              cursor: trustedAllowlistBusy ? 'wait' : 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {trustedAllowlistBusy ? 'Signing…' : '+ Trust (Passkey)'}
                          </button>
                        </div>

                        {platformGasStationAddr &&
                          !trustedRecipients.some(
                            (r) =>
                              !r.isExpired &&
                              r.recipient.toLowerCase() === platformGasStationAddr.toLowerCase()
                          ) && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                disabled={trustedAllowlistBusy || !authSession.passkeyPublicKey}
                                onClick={() =>
                                  void handleProfileTrustedRecipientAction(
                                    'add',
                                    platformGasStationAddr
                                  )
                                }
                                style={{
                                  padding: '5px 11px',
                                  borderRadius: 999,
                                  background: 'rgba(16, 185, 129, 0.12)',
                                  border: '1px solid rgba(52, 211, 153, 0.34)',
                                  color: '#a7f3d0',
                                  fontSize: 11.5,
                                  fontWeight: 600,
                                  cursor: trustedAllowlistBusy ? 'wait' : 'pointer',
                                }}
                              >
                                + Quick-Trust Gas Station ({shortAddr(platformGasStationAddr)})
                              </button>
                            </div>
                          )}

                        {trustedAllowlistError && (
                          <div
                            style={{
                              fontSize: 12,
                              color: '#fda4af',
                              background: 'rgba(244, 63, 94, 0.14)',
                              border: '1px solid rgba(244, 63, 94, 0.35)',
                              borderRadius: 10,
                              padding: '8px 12px',
                            }}
                          >
                            {trustedAllowlistError}
                          </div>
                        )}

                        {trustedAllowlistSuccess && (
                          <div
                            style={{
                              fontSize: 12,
                              color: '#6ee7b7',
                              background: 'rgba(16, 185, 129, 0.14)',
                              border: '1px solid rgba(52, 211, 153, 0.38)',
                              borderRadius: 10,
                              padding: '8px 12px',
                            }}
                          >
                            {trustedAllowlistSuccess}
                          </div>
                        )}

                        {trustedRecipients.length === 0 ? (
                          <div style={{ fontSize: 12, color: '#64748b' }}>
                            No trusted addresses on-chain yet. Add your personal wallet, Gas Station,
                            or frequent recipients once with Passkey so future transfers skip Passkey.
                          </div>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {trustedRecipients.map((entry) => (
                              <div
                                key={entry.recipient}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  padding: '8px 11px',
                                  borderRadius: 11,
                                  background: 'rgba(255, 255, 255, 0.04)',
                                  border: '1px solid rgba(255, 255, 255, 0.08)',
                                }}
                              >
                                <div
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 8,
                                    minWidth: 0,
                                    flexWrap: 'wrap',
                                  }}
                                >
                                  <span
                                    style={{
                                      fontSize: 12,
                                      fontFamily: 'monospace',
                                      color: '#e2e8f0',
                                    }}
                                  >
                                    {shortAddr(entry.recipient)}
                                  </span>
                                  {entry.isGasStation && (
                                    <span
                                      style={{
                                        fontSize: 10,
                                        padding: '2px 7px',
                                        borderRadius: 999,
                                        background: 'rgba(251, 52, 1, 0.16)',
                                        color: '#ffb9a1',
                                        fontWeight: 600,
                                      }}
                                    >
                                      Gas Station
                                    </span>
                                  )}
                                  <span
                                    style={{
                                      fontSize: 10,
                                      padding: '2px 7px',
                                      borderRadius: 999,
                                      background: entry.isExpired
                                        ? 'rgba(244, 63, 94, 0.16)'
                                        : 'rgba(16, 185, 129, 0.16)',
                                      color: entry.isExpired ? '#fda4af' : '#6ee7b7',
                                      fontWeight: 600,
                                    }}
                                  >
                                    {entry.isExpired ? 'Expired' : 'No Passkey'}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  disabled={trustedAllowlistBusy || !authSession.passkeyPublicKey}
                                  onClick={() =>
                                    void handleProfileTrustedRecipientAction(
                                      'remove',
                                      entry.recipient
                                    )
                                  }
                                  style={{
                                    padding: '4px 10px',
                                    borderRadius: 8,
                                    background: 'rgba(244, 63, 94, 0.12)',
                                    border: '1px solid rgba(244, 63, 94, 0.3)',
                                    color: '#fda4af',
                                    fontSize: 11,
                                    fontWeight: 600,
                                    cursor: trustedAllowlistBusy ? 'wait' : 'pointer',
                                  }}
                                >
                                  Remove
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Send Assets (On & Off Platform — ZK Proof or Passkey Direct Send) */}
                    {authSession.iwalletIdentityId && (
                      <VaultSendAssetsCard
                        balances={allProfileBalances}
                        activePolicy={activePolicyInfo}
                        coinPolicies={coinPolicies}
                        trustedRecipients={trustedRecipients}
                        passkeyPublicKey={authSession.passkeyPublicKey}
                        isMobile={isMobile}
                        onRefreshBalances={() => {
                          void refreshProfileVaultData();
                          void fetchAgentPortfolio();
                        }}
                        onPendingZkIntent={(intent) => {
                          enqueuePendingZkIntents([intent]);
                        }}
                        onSendConfirmed={({ summary, receipt }) => {
                          updateMessagesForConversation(activeConversationIdRef.current, (prev) => [
                            ...prev,
                            {
                              id: createChatMsgId(),
                              createdAtMs: Date.now(),
                              role: 'agent',
                              text: summary,
                              receipt,
                              receipts: receipt ? [receipt] : undefined,
                              timestamp: formatTurnClockTime(),
                            },
                          ]);
                        }}
                      />
                    )}

                    {/* Add Money */}
                    {authSession.iwalletIdentityId && (
                      <div
                        style={{
                          background: 'rgba(14, 14, 14, 0.9)',
                          border: '1px solid rgba(255, 255, 255, 0.1)',
                          borderRadius: 20,
                          padding: isMobile ? 18 : 22,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 10,
                        }}
                      >
                        <div style={{ fontSize: 14, fontWeight: 700, color: '#f5f5f5' }}>
                          Add Money to Your Balance
                        </div>
                        <div style={{ fontSize: 12, color: 'rgba(255, 241, 236, 0.7)', lineHeight: 1.5 }}>
                          Send SUI or USDC from any wallet directly to{' '}
                          <strong>
                            {authSession.iwalletSuinsName ||
                              shortAddr(verifiedIdentityId || authSession.iwalletIdentityId || '')}
                          </strong>
                          , then tap <strong>Refresh Incoming</strong> if it hasn&apos;t appeared yet:
                        </div>
                        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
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
                              minWidth: 200,
                              background: '#d42b00',
                              border: '1px solid #d42b00',
                              color: '#ffffff',
                              borderRadius: 11,
                              padding: '10px 14px',
                              fontWeight: 700,
                              fontSize: 12.5,
                              cursor: 'pointer',
                            }}
                          >
                            {copiedReceiptField ===
                            (authSession.iwalletSuinsName ||
                              verifiedIdentityId ||
                              authSession.iwalletIdentityId)
                              ? '✓ Copied'
                              : `Copy ${authSession.iwalletSuinsName || 'Deposit Address'}`}
                          </button>
                          <button
                            type="button"
                            disabled={stagingReceived}
                            onClick={() => handleStageReceivedCoins()}
                            style={{
                              background: 'rgba(255, 255, 255, 0.08)',
                              border: '1px solid rgba(255, 255, 255, 0.18)',
                              color: '#fff7ed',
                              borderRadius: 11,
                              padding: '10px 14px',
                              fontWeight: 600,
                              fontSize: 12,
                              cursor: 'pointer',
                            }}
                          >
                            {stagingReceived ? 'Checking…' : 'Refresh Incoming'}
                          </button>
                        </div>
                      </div>
                    )}
                      </>
                    )}
                  </>
                )}

                {settingsTab === 'watchers' && (
                  <WatchersSettingsTab
                    onAskAiInChat={(prompt) => {
                      setComposerDraftInjection({ text: prompt, nonce: Date.now() });
                      navigateView('chat');
                    }}
                    onOpenTreasury={(chain) => {
                      if (chain === 'stellar') {
                        setVaultChainTab('stellar');
                        setSettingsTab('vault');
                        return;
                      }
                      if (chain) setTreasuryRail(chain);
                      setSettingsTab('treasury');
                    }}
                    marketAlertsEnabled={marketAlertsEnabled}
                    onToggleMarketAlerts={(next) =>
                      void handleToggleMarketPref('marketAlertsEnabled', next)
                    }
                    isMobile={isMobile}
                  />
                )}

                {settingsTab === 'treasury' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div
                      role="tablist"
                      aria-label="Select treasury chain"
                      style={{
                        display: 'inline-flex',
                        alignSelf: 'flex-start',
                        padding: 3,
                        borderRadius: 11,
                        background: studioTheme.isDark ? '#18181f' : '#f8f9fb',
                        border: `1px solid ${studioTheme.isDark ? '#272730' : '#e5e7eb'}`,
                        gap: 3,
                      }}
                    >
                      {([
                        ['sui', 'Sui MultiSig'],
                        ['solana', 'Solana Squads V4'],
                      ] as const).map(([id, label]) => {
                        const active = treasuryRail === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => setTreasuryRail(id)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              padding: '6px 14px',
                              borderRadius: 8,
                              border: 'none',
                              fontSize: 12.5,
                              fontWeight: active ? 650 : 500,
                              cursor: 'pointer',
                              background: active ? (studioTheme.isDark ? '#111114' : '#ffffff') : 'transparent',
                              color: active ? studioTheme.textPrimary : studioTheme.textMuted,
                              boxShadow: active
                                ? studioTheme.isDark
                                  ? '0 1px 4px rgba(0,0,0,0.45)'
                                  : '0 1px 3px rgba(15,23,42,0.08)'
                                : 'none',
                            }}
                          >
                            {id === 'sui' ? (
                              <SuiLogo size={13} variant="brand" />
                            ) : (
                              <SolanaLogo width={13} variant="gradient" />
                            )}
                            <span>{label}</span>
                          </button>
                        );
                      })}
                    </div>
                    {treasuryRail === 'sui' ? (
                      <SuiMultisigTreasuryTab
                        activeNetwork={chainNetworks.sui}
                        onAskAiInChat={(prompt) => {
                          setComposerDraftInjection({ text: prompt, nonce: Date.now() });
                          navigateView('chat');
                        }}
                        isMobile={isMobile}
                      />
                    ) : (
                      <SquadsTreasuryTab
                        activeCluster={chainNetworks.solana}
                        onAskAiInChat={(prompt) => {
                          setComposerDraftInjection({ text: prompt, nonce: Date.now() });
                          navigateView('chat');
                        }}
                        isMobile={isMobile}
                      />
                    )}
                  </div>
                )}

                {settingsTab === 'memory' && (
                  <>
                    <MemWalBackupPanel
                      isOpen={isSettingsView && settingsTab === 'memory'}
                      isMobile={isMobile}
                      passkeyPublicKey={authSession.passkeyPublicKey}
                      onRefreshBalances={() => {
                        void refreshProfileVaultData();
                        void fetchAgentPortfolio();
                      }}
                    />
                    <div
                      style={{
                        background: 'rgba(14, 14, 14, 0.88)',
                        border: '1px solid rgba(255, 186, 120, 0.22)',
                        borderRadius: 20,
                        padding: isMobile ? 16 : 22,
                        backdropFilter: 'blur(18px)',
                        WebkitBackdropFilter: 'blur(18px)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 12,
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 16, fontWeight: 700, color: '#fff7ed' }}>
                          What Your Assistant Remembers
                        </div>
                        <div style={{ fontSize: 12, color: 'rgba(255, 247, 237, 0.62)', marginTop: 2 }}>
                          View, search, or edit saved contacts, preferences, and notes.
                        </div>
                      </div>
                      <AgentMemoryPanel
                        isOpen={isSettingsView && settingsTab === 'memory'}
                        agentHandle={authSession.iwalletSuinsName || authSession.iwalletAgentName}
                        userStorageKey={workspaceUserKey}
                      />
                    </div>
                  </>
                )}

                {settingsTab === 'security' && (() => {
                  const hasLocalKey = localZkSecretStatus.hasLocalSecret;
                  const isLegacySeal = authSession.custodyMode === 'agent-seal';
                  const activeIdentityHash =
                    localZkSecretStatus.identityHashHex ||
                    onChainIWallet?.identityHashHex ||
                    authSession.iwalletIdentityHashHex ||
                    serverStatus?.iwalletIdentityHashHex ||
                    null;
                  const canNativeShare =
                    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

                  const importKeyCard = (
                    <div
                      key="import-zk-card"
                      style={{
                        background: !hasLocalKey && !isLegacySeal
                          ? 'rgba(251, 52, 1, 0.09)'
                          : 'rgba(14, 14, 14, 0.88)',
                        border: !hasLocalKey && !isLegacySeal
                          ? '1px solid rgba(251, 52, 1, 0.45)'
                          : '1px solid rgba(255, 255, 255, 0.12)',
                        borderRadius: 20,
                        padding: isMobile ? 18 : 24,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 12,
                        fontSize: 12.5,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ color: '#fff1ec', fontWeight: 700, fontSize: 15 }}>
                          Import ZK Key to This Device
                        </span>
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            padding: '3px 9px',
                            borderRadius: 999,
                            background: 'rgba(251, 52, 1, 0.16)',
                            border: '1px solid rgba(251, 52, 1, 0.4)',
                            color: '#ff8d69',
                          }}
                        >
                          1-Click Local Verify
                        </span>
                      </div>
                      <div style={{ fontSize: 12, color: 'rgba(255, 247, 237, 0.72)', lineHeight: 1.5 }}>
                        {hasLocalKey
                          ? 'Need to restore or import your ZK secret file? Select your .iwallet-key.json file or paste an iwallet-secret-v1:... string below — no password needed.'
                          : 'Import the .iwallet-key.json file or iwallet-secret-v1:... string exported from your original device. No password is needed — your browser verifies the Poseidon hash locally and saves the key in WebCrypto IndexedDB.'}
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                          <label
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              minHeight: 38,
                              background: 'rgba(16, 185, 129, 0.2)',
                              border: '1px solid rgba(52, 211, 153, 0.45)',
                              color: '#6ee7b7',
                              borderRadius: 10,
                              padding: '8px 14px',
                              fontSize: 12,
                              fontWeight: 700,
                              cursor: unlockingRecoveryBackup ? 'wait' : 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            📂 Import .iwallet-key.json File
                            <input
                              type="file"
                              accept=".json,application/json,text/plain,*/*"
                              style={{ display: 'none' }}
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                if (file) {
                                  void handleImportZkBackup(file, {
                                    autoExecutePending: false,
                                    focusTarget: 'settings',
                                  });
                                }
                                e.target.value = '';
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() => setShowRecoveryPasteBox((v) => !v)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              minHeight: 38,
                              background: 'rgba(251, 52, 1, 0.14)',
                              border: '1px solid rgba(251, 52, 1, 0.42)',
                              color: '#ff8d69',
                              borderRadius: 10,
                              padding: '8px 14px',
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {showRecoveryPasteBox ? 'Hide Paste Box' : '📋 Paste ZK Secret'}
                          </button>
                        </div>

                        {!pendingImportBackup && showRecoveryPasteBox && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            <textarea
                              rows={3}
                              value={pastedRecoveryCode}
                              onChange={(e) => setPastedRecoveryCode(e.target.value)}
                              placeholder="Paste iwallet-secret-v1:... string or .iwallet-key.json contents"
                              style={{
                                width: '100%',
                                boxSizing: 'border-box',
                                background: 'rgba(0, 0, 0, 0.38)',
                                border: '1px solid rgba(255, 255, 255, 0.18)',
                                borderRadius: 10,
                                padding: '9px 11px',
                                color: '#fff7ed',
                                fontSize: 12,
                                fontFamily: 'monospace',
                                resize: 'vertical',
                              }}
                            />
                            <button
                              type="button"
                              disabled={unlockingRecoveryBackup || !pastedRecoveryCode.trim()}
                              onClick={() =>
                                void handleUnlockPendingOrPastedBackup(undefined, {
                                  autoExecutePending: false,
                                  focusTarget: 'settings',
                                })
                              }
                              style={{
                                alignSelf: isMobile ? 'stretch' : 'flex-start',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                minHeight: 40,
                                background: 'rgba(16, 185, 129, 0.26)',
                                border: '1px solid rgba(52, 211, 153, 0.52)',
                                color: '#6ee7b7',
                                borderRadius: 10,
                                padding: '9px 16px',
                                fontSize: 12,
                                fontWeight: 700,
                                cursor: unlockingRecoveryBackup ? 'wait' : 'pointer',
                                opacity: pastedRecoveryCode.trim() ? 1 : 0.6,
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {unlockingRecoveryBackup
                                ? 'Verifying & Saving…'
                                : '🔓 Import & Save ZK Key on This Device'}
                            </button>
                          </div>
                        )}

                        {pendingImportBackup && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: 8,
                                flexWrap: 'wrap',
                                background: 'rgba(245, 158, 11, 0.12)',
                                border: '1px solid rgba(251, 191, 36, 0.35)',
                                borderRadius: 10,
                                padding: '8px 11px',
                                fontSize: 12,
                                color: '#fde68a',
                              }}
                            >
                              <span style={{ overflowWrap: 'anywhere' }}>
                                Legacy password-encrypted backup loaded:{' '}
                                <strong>{pendingImportFileName || 'iwallet-zk-backup-v1'}</strong>
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setPendingImportBackup(null);
                                  setPendingImportFileName(null);
                                  setBackupPassphrase('');
                                }}
                                style={{
                                  background: 'transparent',
                                  border: 'none',
                                  color: 'rgba(255,247,237,0.75)',
                                  fontSize: 11.5,
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                }}
                              >
                                Clear
                              </button>
                            </div>
                            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                              <div
                                style={{
                                  flex: isMobile ? '1 1 100%' : '1 1 220px',
                                  display: 'flex',
                                  alignItems: 'center',
                                  background: 'rgba(0, 0, 0, 0.38)',
                                  border: '1px solid rgba(255, 255, 255, 0.18)',
                                  borderRadius: 10,
                                  paddingRight: 6,
                                  minWidth: 0,
                                }}
                              >
                                <input
                                  ref={settingsImportPassInputRef}
                                  type={showImportPassword ? 'text' : 'password'}
                                  value={backupPassphrase}
                                  onChange={(e) => setBackupPassphrase(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void handleUnlockPendingOrPastedBackup(undefined, {
                                        autoExecutePending: false,
                                        focusTarget: 'settings',
                                      });
                                    }
                                  }}
                                  placeholder="Password for legacy encrypted backup"
                                  style={{
                                    flex: 1,
                                    minWidth: 0,
                                    background: 'transparent',
                                    border: 'none',
                                    padding: '9px 12px',
                                    color: '#fff7ed',
                                    fontSize: 12.5,
                                    outline: 'none',
                                  }}
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowImportPassword((v) => !v)}
                                  style={{
                                    background: 'transparent',
                                    border: 'none',
                                    color: 'rgba(255, 247, 237, 0.65)',
                                    fontSize: 11,
                                    fontWeight: 600,
                                    padding: '4px 8px',
                                    cursor: 'pointer',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {showImportPassword ? 'Hide' : 'Show'}
                                </button>
                              </div>
                              <button
                                type="button"
                                disabled={unlockingRecoveryBackup}
                                onClick={() =>
                                  void handleUnlockPendingOrPastedBackup(undefined, {
                                    autoExecutePending: false,
                                    focusTarget: 'settings',
                                  })
                                }
                                style={{
                                  flex: isMobile ? '1 1 100%' : '0 0 auto',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  minHeight: 40,
                                  background: 'rgba(16, 185, 129, 0.26)',
                                  border: '1px solid rgba(52, 211, 153, 0.52)',
                                  color: '#6ee7b7',
                                  borderRadius: 10,
                                  padding: '9px 16px',
                                  fontSize: 12,
                                  fontWeight: 700,
                                  cursor: unlockingRecoveryBackup ? 'wait' : 'pointer',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {unlockingRecoveryBackup
                                  ? 'Decrypting & Saving…'
                                  : '🔓 Decrypt & Save Legacy Backup'}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      {backupStatusMsg && (
                        <div
                          style={{
                            fontSize: 11.5,
                            lineHeight: 1.45,
                            color: backupStatusMsg.startsWith('✓') ? '#6ee7b7' : '#fda4af',
                            overflowWrap: 'anywhere',
                          }}
                        >
                          {backupStatusMsg}
                        </div>
                      )}
                    </div>
                  );

                  const exportKeyCard = (
                    <div
                      key="export-zk-card"
                      style={{
                        background: 'rgba(14, 14, 14, 0.88)',
                        border: hasLocalKey
                          ? '1px solid rgba(52, 211, 153, 0.34)'
                          : '1px solid rgba(255, 255, 255, 0.1)',
                        borderRadius: 20,
                        padding: isMobile ? 18 : 24,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 12,
                        fontSize: 12.5,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ color: '#fff7ed', fontWeight: 700, fontSize: 15 }}>
                          Export ZK Secret for Another Device
                        </span>
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            padding: '3px 9px',
                            borderRadius: 999,
                            background: 'rgba(16, 185, 129, 0.14)',
                            border: '1px solid rgba(52, 211, 153, 0.34)',
                            color: '#6ee7b7',
                          }}
                        >
                          1-Click • No Password
                        </span>
                      </div>

                      {hasLocalKey ? (
                        <>
                          <div
                            style={{
                              fontSize: 12,
                              color: '#fde68a',
                              lineHeight: 1.5,
                              background: 'rgba(245, 158, 11, 0.09)',
                              border: '1px solid rgba(251, 191, 36, 0.32)',
                              borderRadius: 10,
                              padding: '9px 11px',
                            }}
                          >
                            <strong>Keep this secret private:</strong> Anyone with it can authorize agent transfers up to your spending cap. Your Passkey stays the vault owner and can reset this key anytime.
                          </div>

                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              disabled={exportingBackup}
                              onClick={() => void handleExportZkBackup()}
                              style={{
                                flex: isMobile ? '1 1 100%' : '0 0 auto',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                minHeight: 38,
                                background: 'rgba(16, 185, 129, 0.22)',
                                border: '1px solid rgba(52, 211, 153, 0.48)',
                                color: '#6ee7b7',
                                borderRadius: 10,
                                padding: '8px 14px',
                                fontSize: 12,
                                fontWeight: 700,
                                cursor: exportingBackup ? 'wait' : 'pointer',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              ⬇ Download .iwallet-key.json
                            </button>
                            <button
                              type="button"
                              disabled={exportingBackup}
                              onClick={() => void handleCopyRecoveryCode()}
                              style={{
                                flex: isMobile ? '1 1 100%' : '0 0 auto',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                minHeight: 38,
                                background: 'rgba(251, 52, 1, 0.16)',
                                border: '1px solid rgba(251, 52, 1, 0.44)',
                                color: '#ff8d69',
                                borderRadius: 10,
                                padding: '8px 14px',
                                fontSize: 12,
                                fontWeight: 600,
                                cursor: exportingBackup ? 'wait' : 'pointer',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              📋 Copy ZK Secret
                            </button>
                            {canNativeShare && (
                              <button
                                type="button"
                                disabled={exportingBackup}
                                onClick={() => void handleShareZkBackup()}
                                style={{
                                  flex: isMobile ? '1 1 100%' : '0 0 auto',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  minHeight: 38,
                                  background: 'rgba(255, 92, 43, 0.14)',
                                  border: '1px solid rgba(255, 92, 43, 0.4)',
                                  color: '#ffb9a1',
                                  borderRadius: 10,
                                  padding: '8px 14px',
                                  fontSize: 12,
                                  fontWeight: 600,
                                  cursor: exportingBackup ? 'wait' : 'pointer',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                ↗ Share ZK Key
                              </button>
                            )}
                          </div>

                          {generatedRecoveryCode && (
                            <div
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 6,
                                background: 'rgba(0, 0, 0, 0.3)',
                                border: '1px solid rgba(251, 52, 1, 0.32)',
                                borderRadius: 10,
                                padding: '9px 11px',
                              }}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                <span style={{ fontSize: 11, fontWeight: 600, color: '#ffddd1' }}>
                                  Direct ZK Secret (select &amp; copy if needed)
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setGeneratedRecoveryCode('')}
                                  style={{
                                    background: 'transparent',
                                    border: 'none',
                                    color: 'rgba(255, 247, 237, 0.6)',
                                    fontSize: 11,
                                    cursor: 'pointer',
                                  }}
                                >
                                  Hide
                                </button>
                              </div>
                              <textarea
                                readOnly
                                rows={2}
                                value={generatedRecoveryCode}
                                onFocus={(e) => e.currentTarget.select()}
                                style={{
                                  width: '100%',
                                  boxSizing: 'border-box',
                                  background: 'rgba(0, 0, 0, 0.45)',
                                  border: '1px solid rgba(255, 255, 255, 0.14)',
                                  borderRadius: 8,
                                  padding: '7px 9px',
                                  color: '#e0f2fe',
                                  fontSize: 11,
                                  fontFamily: 'monospace',
                                  resize: 'vertical',
                                }}
                              />
                            </div>
                          )}

                          {exportStatusMsg && (
                            <div
                              style={{
                                fontSize: 11.5,
                                lineHeight: 1.45,
                                color: exportStatusMsg.startsWith('✓') ? '#6ee7b7' : '#fda4af',
                                overflowWrap: 'anywhere',
                              }}
                            >
                              {exportStatusMsg}
                            </div>
                          )}

                          <div
                            style={{
                              fontSize: 11,
                              color: 'rgba(255, 247, 237, 0.58)',
                              lineHeight: 1.5,
                              paddingTop: 6,
                              borderTop: '1px solid rgba(255, 255, 255, 0.08)',
                            }}
                          >
                            <strong>How to transfer:</strong> 1) Download or copy your ZK secret here → 2) Move it privately (AirDrop, Files, or password manager) → 3) Open <strong>Settings → Security</strong> on your other device and import it in 1 click.
                          </div>
                        </>
                      ) : (
                        <div style={{ fontSize: 12, color: 'rgba(255, 247, 237, 0.65)', lineHeight: 1.5 }}>
                          Your ZK key is not stored on this device yet. Open <strong>Settings → Security</strong> on the device where you created your wallet to export <code>.iwallet-key.json</code> or copy your ZK secret, then import it above — or reset your key with your Passkey below.
                        </div>
                      )}
                    </div>
                  );

                  const resetKeyCard = (
                    <div
                      key="reset-zk-card"
                      style={{
                        background: 'rgba(14, 14, 14, 0.88)',
                        border: '1px solid rgba(253, 186, 116, 0.34)',
                        borderRadius: 20,
                        padding: isMobile ? 18 : 24,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 12,
                        fontSize: 12.5,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ color: '#fff7ed', fontWeight: 700, fontSize: 15 }}>
                          Lost Old Device? Reset ZK Key
                        </span>
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            padding: '3px 9px',
                            borderRadius: 999,
                            background: 'rgba(255, 148, 41, 0.16)',
                            border: '1px solid rgba(253, 186, 116, 0.38)',
                            color: '#fed7aa',
                          }}
                        >
                          Passkey On-Chain Rotation
                        </span>
                      </div>

                      <div style={{ fontSize: 12, color: 'rgba(255, 247, 237, 0.74)', lineHeight: 1.55 }}>
                        Use your <strong>Passkey</strong> to generate a brand-new ZK secret directly on this device and update your vault on Sui Testnet (<code>rotate_identity_hash_v6</code>). Your <strong>vault ID, SUI/USDC balances, spending caps, and .{SUINS_PARENT_DOMAIN} username</strong> stay completely intact, while the old key is permanently invalidated.
                      </div>

                      {!confirmingZkKeyReset && hasLocalKey ? (
                        <button
                          type="button"
                          disabled={resettingZkKey}
                          onClick={() => {
                            setConfirmingZkKeyReset(true);
                            setResetZkKeyStatusMsg(null);
                          }}
                          style={{
                            alignSelf: isMobile ? 'stretch' : 'flex-start',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            minHeight: 40,
                            background: 'rgba(255, 148, 41, 0.16)',
                            border: '1px solid rgba(253, 186, 116, 0.44)',
                            color: '#fed7aa',
                            borderRadius: 10,
                            padding: '9px 16px',
                            fontSize: 12,
                            fontWeight: 700,
                            cursor: resettingZkKey ? 'wait' : 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          🔄 Reset ZK Key with Passkey
                        </button>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          {hasLocalKey && (
                            <div
                              style={{
                                fontSize: 11.5,
                                color: '#fde68a',
                                background: 'rgba(245, 158, 11, 0.1)',
                                border: '1px solid rgba(251, 191, 36, 0.35)',
                                borderRadius: 10,
                                padding: '8px 11px',
                              }}
                            >
                              Rotating replaces your vault&apos;s ZK key on-chain. Any other device still holding the previous key will need the new key exported from this device.
                            </div>
                          )}
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              disabled={resettingZkKey}
                              onClick={() => void handleResetZkKeyWithPasskey()}
                              style={{
                                flex: isMobile ? '1 1 100%' : '0 0 auto',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                minHeight: 40,
                                background:
                                  'linear-gradient(135deg, rgba(255, 148, 41, 0.32), rgba(245, 158, 11, 0.24))',
                                border: '1px solid rgba(253, 186, 116, 0.6)',
                                color: '#fff7ed',
                                borderRadius: 10,
                                padding: '9px 16px',
                                fontSize: 12,
                                fontWeight: 700,
                                cursor: resettingZkKey ? 'wait' : 'pointer',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {resettingZkKey
                                ? 'Signing with Passkey & Rotating On-Chain…'
                                : hasLocalKey
                                  ? '✓ Confirm & Reset ZK Key with Passkey'
                                  : '🔄 Reset ZK Key with Passkey'}
                            </button>
                            {hasLocalKey && (
                              <button
                                type="button"
                                disabled={resettingZkKey}
                                onClick={() => setConfirmingZkKeyReset(false)}
                                style={{
                                  flex: isMobile ? '1 1 100%' : '0 0 auto',
                                  minHeight: 40,
                                  background: 'rgba(255, 255, 255, 0.06)',
                                  border: '1px solid rgba(255, 255, 255, 0.16)',
                                  color: 'rgba(255, 247, 237, 0.75)',
                                  borderRadius: 10,
                                  padding: '9px 14px',
                                  fontSize: 12,
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                }}
                              >
                                Cancel
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {resetZkKeyStatusMsg && (
                        <div
                          style={{
                            fontSize: 11.5,
                            lineHeight: 1.45,
                            color: resetZkKeyStatusMsg.startsWith('✓') ? '#6ee7b7' : '#fda4af',
                            overflowWrap: 'anywhere',
                          }}
                        >
                          {resetZkKeyStatusMsg}
                          {resetZkKeyTxUrl && (
                            <>
                              {' '}
                              <a
                                href={resetZkKeyTxUrl}
                                target="_blank"
                                rel="noreferrer"
                                style={{ color: '#ff8d69', textDecoration: 'underline', fontWeight: 600 }}
                              >
                                View on Suiscan ↗
                              </a>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );

                  return (
                    <>
                      {/* Device-Only ZK Key Custody Status Card */}
                      <div
                        style={{
                          background:
                            isLegacySeal || !hasLocalKey
                              ? 'rgba(245, 158, 11, 0.09)'
                              : 'rgba(16, 185, 129, 0.08)',
                          border:
                            isLegacySeal || !hasLocalKey
                              ? '1px solid rgba(251, 191, 36, 0.38)'
                              : '1px solid rgba(52, 211, 153, 0.34)',
                          borderRadius: 20,
                          padding: isMobile ? 18 : 24,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 12,
                          fontSize: 12.5,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                          <span style={{ color: '#fff7ed', fontWeight: 700, fontSize: 15 }}>
                            Device-Only ZK Key Custody
                          </span>
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              padding: '3px 10px',
                              borderRadius: 999,
                              background:
                                !isLegacySeal && hasLocalKey
                                  ? 'rgba(16, 185, 129, 0.2)'
                                  : 'rgba(245, 158, 11, 0.2)',
                              color: !isLegacySeal && hasLocalKey ? '#6ee7b7' : '#fcd34d',
                            }}
                          >
                            {isLegacySeal
                              ? 'Legacy Mysten Seal'
                              : hasLocalKey
                                ? localZkSecretStatus.activeSource === 'both' ||
                                  localZkSecretStatus.activeSource === 'machine'
                                  ? 'Active — Machine Vault ✓'
                                  : 'Active — This Browser ✓'
                                : 'Import or Reset Needed'}
                          </span>
                        </div>

                        <div style={{ fontSize: 12, color: 'rgba(255, 247, 237, 0.74)', lineHeight: 1.5 }}>
                          {isLegacySeal ? (
                            <>
                              This vault currently uses legacy <strong>Mysten Seal</strong> server-assisted decryption. Switch to <strong>Device-Only AES-256-GCM</strong> to wipe the Seal ciphertext from the server so zero-knowledge secrets live strictly on your devices.
                            </>
                          ) : localZkSecretStatus.activeSource === 'both' ||
                            localZkSecretStatus.activeSource === 'machine' ? (
                            <>
                              Your ZK key is active in your <strong>Machine Vault</strong> (<code>{localZkSecretStatus.machineVaultDir || '~/.iwallet/zk-keys'}</code>) via the local loopback signer (<code>127.0.0.1:4789</code>). Any allowlisted origin (<code>localhost:3000</code>, <code>iwalletfi.vercel.app</code>) and browser on this machine shares it automatically — raw secrets never leave your disk or touch our backend.
                            </>
                          ) : (
                            <>
                              Your ZK private key lives strictly on your device (never stored on our backend). On desktop, run the local Machine Signer to share keys across <code>localhost:3000</code> and <code>iwalletfi.vercel.app</code> from <code>~/.iwallet/zk-keys/</code>; on mobile, keys are wrapped locally in WebCrypto IndexedDB.
                            </>
                          )}
                        </div>

                        {activeIdentityHash && (
                          <div
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              alignSelf: 'flex-start',
                              fontSize: 11,
                              fontFamily: 'monospace',
                              color: 'rgba(255, 247, 237, 0.68)',
                              background: 'rgba(0, 0, 0, 0.28)',
                              border: '1px solid rgba(255, 255, 255, 0.1)',
                              borderRadius: 999,
                              padding: '4px 10px',
                            }}
                          >
                            <span>Identity Commitment:</span>
                            <strong style={{ color: '#a7f3d0' }}>{shortAddr(activeIdentityHash)}</strong>
                          </div>
                        )}

                        {!isLegacySeal && (
                          <div
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 7,
                              background: 'rgba(0, 0, 0, 0.26)',
                              border: '1px solid rgba(255, 255, 255, 0.1)',
                              borderRadius: 12,
                              padding: '10px 12px',
                              fontSize: 11.5,
                              color: 'rgba(255, 247, 237, 0.74)',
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
                              <span style={{ fontWeight: 700, color: '#fed7aa' }}>
                                Local Key Storage Status
                              </span>
                              <button
                                type="button"
                                onClick={() => void refreshLocalZkVaultStatus()}
                                style={{
                                  background: 'rgba(255, 255, 255, 0.06)',
                                  border: '1px solid rgba(255, 255, 255, 0.16)',
                                  color: '#e2e8f0',
                                  borderRadius: 8,
                                  padding: '3px 9px',
                                  fontSize: 11,
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                }}
                              >
                                ↻ Refresh
                              </button>
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                              <div>
                                <strong style={{ color: localZkSecretStatus.machineSignerReachable ? '#6ee7b7' : '#fcd34d' }}>
                                  {localZkSecretStatus.machineSignerReachable ? '●' : '○'} Machine Vault (127.0.0.1:4789):
                                </strong>{' '}
                                {localZkSecretStatus.machineSignerReachable ? (
                                  <>
                                    Connected — <code>{localZkSecretStatus.machineVaultDir || '~/.iwallet/zk-keys'}</code> (
                                    {localZkSecretStatus.machineKeyCount} key
                                    {localZkSecretStatus.machineKeyCount === 1 ? '' : 's'})
                                  </>
                                ) : (
                                  <>
                                    Not detected on this device
                                    {!isMobile && (
                                      <>
                                        {' '}— start locally with <code>pnpm --dir backend run signer</code> or{' '}
                                        <code>./scripts/dev-local.sh</code>
                                      </>
                                    )}
                                  </>
                                )}
                              </div>
                              <div>
                                <strong style={{ color: localZkSecretStatus.browserKeyCount > 0 ? '#6ee7b7' : 'rgba(255,247,237,0.6)' }}>
                                  {localZkSecretStatus.browserKeyCount > 0 ? '●' : '○'} Browser Origin:
                                </strong>{' '}
                                <code>{localZkSecretStatus.browserOrigin || (typeof window !== 'undefined' ? window.location.origin : '')}</code>{' '}
                                ({localZkSecretStatus.browserKeyCount} key
                                {localZkSecretStatus.browserKeyCount === 1 ? '' : 's'} in IndexedDB)
                              </div>
                            </div>

                            {localZkSecretStatus.activeSource === 'browser' &&
                              localZkSecretStatus.machineSignerReachable && (
                                <button
                                  type="button"
                                  disabled={syncingToMachineVault}
                                  onClick={() => void handleSyncBrowserKeyToMachineVault()}
                                  style={{
                                    alignSelf: isMobile ? 'stretch' : 'flex-start',
                                    marginTop: 2,
                                    background: 'rgba(16, 185, 129, 0.2)',
                                    border: '1px solid rgba(52, 211, 153, 0.48)',
                                    color: '#6ee7b7',
                                    borderRadius: 9,
                                    padding: '7px 12px',
                                    fontSize: 11.5,
                                    fontWeight: 700,
                                    cursor: syncingToMachineVault ? 'wait' : 'pointer',
                                  }}
                                >
                                  {syncingToMachineVault
                                    ? 'Saving to Machine Vault…'
                                    : '💾 Save Key to Machine Vault (~/.iwallet/zk-keys/)'}
                                </button>
                              )}

                            {machineSyncMsg && (
                              <div
                                style={{
                                  fontSize: 11.5,
                                  color: machineSyncMsg.startsWith('✓') ? '#6ee7b7' : '#fda4af',
                                  overflowWrap: 'anywhere',
                                }}
                              >
                                {machineSyncMsg}
                              </div>
                            )}
                          </div>
                        )}

                        {pendingZkIntents.length > 0 && (hasLocalKey || isLegacySeal) && (
                          <div
                            style={{
                              display: 'flex',
                              flexWrap: 'wrap',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 10,
                              background: 'rgba(16, 185, 129, 0.14)',
                              border: '1px solid rgba(52, 211, 153, 0.48)',
                              borderRadius: 12,
                              padding: '10px 12px',
                            }}
                          >
                            <span style={{ fontSize: 12, color: '#a7f3d0', fontWeight: 600 }}>
                              ✓ ZK key ready — {pendingZkIntents.length} pending action
                              {pendingZkIntents.length > 1 ? 's' : ''} waiting in Studio.
                            </span>
                            <button
                              type="button"
                              onClick={() => navigateView('hub')}
                              style={{
                                background: 'rgba(16, 185, 129, 0.28)',
                                border: '1px solid rgba(52, 211, 153, 0.55)',
                                color: '#6ee7b7',
                                borderRadius: 10,
                                padding: '8px 13px',
                                fontSize: 12,
                                fontWeight: 700,
                                cursor: 'pointer',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              ← Return &amp; Execute Pending Action
                            </button>
                          </div>
                        )}

                        {isLegacySeal && (
                          <div
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 8,
                              background: 'rgba(0, 0, 0, 0.26)',
                              border: '1px solid rgba(251, 52, 1, 0.36)',
                              borderRadius: 12,
                              padding: '10px 12px',
                            }}
                          >
                            <button
                              type="button"
                              disabled={migratingToAes}
                              onClick={() => void handleMigrateVaultToAes()}
                              style={{
                                background: '#1c0600',
                                border: '1px solid rgba(251, 52, 1, 0.45)',
                                color: '#ffefe9',
                                borderRadius: 11,
                                padding: '10px 14px',
                                fontSize: 12.5,
                                fontWeight: 700,
                                cursor: migratingToAes ? 'wait' : 'pointer',
                              }}
                            >
                              {migratingToAes
                                ? 'Migrating to Device-Only Custody…'
                                : '🔐 Switch to Device-Only AES-256-GCM'}
                            </button>
                            <div style={{ fontSize: 11, color: 'rgba(255, 247, 237, 0.65)' }}>
                              After switching, export your <code>.iwallet-key.json</code> secret below to copy it to other devices.
                            </div>
                            {migrateAesError && (
                              <div style={{ fontSize: 11.5, color: '#fda4af' }}>{migrateAesError}</div>
                            )}
                            {migrateAesSuccess && (
                              <div style={{ fontSize: 11.5, color: '#6ee7b7' }}>{migrateAesSuccess}</div>
                            )}
                          </div>
                        )}
                      </div>

                      {!hasLocalKey && !isLegacySeal ? (
                        <>
                          {importKeyCard}
                          {resetKeyCard}
                          {exportKeyCard}
                        </>
                      ) : (
                        <>
                          {exportKeyCard}
                          {importKeyCard}
                          {resetKeyCard}
                        </>
                      )}

                      {/* Sign-In Methods & Account Actions */}
                    <div
                      style={{
                        background: 'rgba(14, 14, 14, 0.88)',
                        border: '1px solid rgba(255, 255, 255, 0.12)',
                        borderRadius: 20,
                        padding: isMobile ? 18 : 24,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 14,
                      }}
                    >
                      <div style={{ fontSize: 15, fontWeight: 700, color: '#fff7ed' }}>
                        Sign-In Methods
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            padding: '10px 14px',
                            borderRadius: 12,
                            background: 'rgba(16, 185, 129, 0.08)',
                            border: '1px solid rgba(52, 211, 153, 0.28)',
                          }}
                        >
                          <span style={{ fontSize: 12.5, fontWeight: 600, color: '#fff7ed' }}>
                            Google ({authSession.gmail})
                          </span>
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              padding: '2px 9px',
                              borderRadius: 999,
                              background: 'rgba(16, 185, 129, 0.2)',
                              color: '#6ee7b7',
                            }}
                          >
                            Connected
                          </span>
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            padding: '10px 14px',
                            borderRadius: 12,
                            background: 'rgba(255, 255, 255, 0.03)',
                            border: '1px solid rgba(255, 255, 255, 0.08)',
                          }}
                        >
                          <span style={{ fontSize: 12.5, color: 'rgba(255, 247, 237, 0.52)' }}>
                            Apple
                          </span>
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              padding: '2px 9px',
                              borderRadius: 999,
                              background: 'rgba(255, 255, 255, 0.08)',
                              color: 'rgba(254, 215, 170, 0.72)',
                            }}
                          >
                            Soon
                          </span>
                        </div>
                      </div>

                      {authSession.iwalletIdentityId && (
                        <div
                          style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            justifyContent: 'flex-start',
                            alignItems: 'center',
                            gap: 10,
                            paddingTop: 10,
                            borderTop: '1px solid rgba(255, 255, 255, 0.08)',
                          }}
                        >
                          <button
                            type="button"
                            onClick={openDeleteAgentModal}
                            style={{
                              background: 'rgba(244, 63, 94, 0.08)',
                              border: '1px solid rgba(244, 63, 94, 0.28)',
                              color: '#fda4af',
                              borderRadius: 9,
                              padding: '7px 13px',
                              fontSize: 12,
                              fontWeight: 550,
                              cursor: 'pointer',
                            }}
                          >
                            Remove Assistant…
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                  );
                })()}
              </div>
            </div>
              );
            })()}
          </div>
        </main>
      ) : (
      /* =========================================================
          LIQUID-GLASS FULL-HEIGHT CHAT STAGE OVER FULL-BLEED WALLPAPER
          Messages glide smoothly underneath the floating glass top & bottom pills
         ========================================================= */
      <main
        style={{
          position: 'relative',
          zIndex: 12,
          flex: 1,
          width: '100%',
          maxWidth: '100%',
          height: '100%',
          margin: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          padding: 0,
          boxSizing: 'border-box',
          minHeight: 0,
          background: 'transparent',
        }}
      >
        {showKimiHero ? (
          <>
            <div
              style={{
                flex: 1,
                width: '100%',
                maxWidth: 740,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: isMobile ? '78px 14px 86px' : '84px 20px 92px',
                boxSizing: 'border-box',
              }}
            >
              {/* Liquid-Glass Frosted Welcome Card over Wallpaper */}
              <div
                style={{
                  width: '100%',
                  maxWidth: 420,
                  background: studioTheme.tgGlassBgStrong,
                  backdropFilter: 'blur(24px) saturate(165%)',
                  WebkitBackdropFilter: 'blur(24px) saturate(165%)',
                  border: `1px solid ${studioTheme.tgGlassBorder}`,
                  borderRadius: 24,
                  padding: isMobile ? '22px 18px' : '26px 24px',
                  boxShadow: studioTheme.tgGlassShadow,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  textAlign: 'center',
                  gap: 12,
                }}
              >
                <div
                  style={{
                    width: 54,
                    height: 54,
                    borderRadius: 16,
                    background: studioTheme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(251, 52, 1, 0.09)',
                    border: `1px solid ${studioTheme.tgGlassBorder}`,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <IWalletLogo variant="mark" size={26} title="iWallet" />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <h1
                    style={{
                      margin: 0,
                      fontSize: isMobile ? 19 : 21,
                      fontWeight: 680,
                      letterSpacing: '-0.025em',
                      color: studioTheme.textPrimary,
                    }}
                  >
                    {authSession.agentCallName || 'iWallet AI'}
                  </h1>
                  <p
                    style={{
                      margin: 0,
                      fontSize: 13.5,
                      lineHeight: 1.45,
                      color: studioTheme.textSecondary,
                    }}
                  >
                    Send SUI or SOL, swap tokens, audit mints, or talk live — all from one place.
                  </p>
                </div>

                {/* Quick-Start Prompt Chips */}
                <div
                  style={{
                    width: '100%',
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'center',
                    gap: 7,
                    marginTop: 4,
                  }}
                >
                  {[
                    { label: 'Check balance', prompt: 'Check my live wallet balance' },
                    { label: 'Swap SUI → USDC', prompt: 'Swap 1 SUI to USDC' },
                    { label: 'Audit JUP', prompt: 'Run a full Solana token due diligence on JUP' },
                    { label: 'Recent activity', prompt: 'Show my recent transactions' },
                  ].map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={() => void sendVoiceOrChatPrompt(chip.prompt)}
                      style={{
                        padding: '7px 12px',
                        borderRadius: 999,
                        border: `1px solid ${studioTheme.tgGlassBorder}`,
                        background: studioTheme.tgGlassPillBg,
                        color: studioTheme.textPrimary,
                        fontSize: 12.5,
                        fontWeight: 540,
                        cursor: 'pointer',
                        transition: 'background-color 0.14s ease',
                      }}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Bottom Floating Liquid-Glass Single-Pill Composer */}
            <div
              style={{
                position: 'absolute',
                bottom: isMobile ? 'calc(10px + env(safe-area-inset-bottom, 0px))' : 14,
                left: '50%',
                transform: 'translateX(-50%)',
                width: isMobile ? 'calc(100% - 20px)' : 'calc(100% - 36px)',
                maxWidth: 740,
                zIndex: 40,
              }}
            >
              <ComposerBar
                audioPermission={audioPermission}
                requestingAudio={requestingAudio}
                onRequestAudio={stableRequestAudio}
                onStartVoice={stableStartVoice}
                onToggleMute={stableToggleLiveMute}
                onEndVoice={stableEndVoice}
                onInterruptSpeaking={stableInterruptVoice}
                onResumeVoice={stableResumeVoice}
                onRetryWakeLock={stableRetryWakeLock}
                onSendPrompt={stableSendPrompt}
                isAuthenticated={Boolean(authSession)}
                isMobile={isMobile}
                isSessionReady={isSessionReady}
                isLiveActive={isLiveActive}
                isLiveMuted={isLiveMuted}
                isStartingMic={isStartingMic}
                isStandbyWake={isStandbyWake}
                isLiveConnecting={isLiveConnecting}
                isLiveRecovering={isLiveRecovering}
                needsTapToResume={needsTapToResume}
                wakeLockStatus={wakeLockStatus}
                liveError={liveError}
                aiState={aiState}
                interactionLevelRef={interactionLevelRef}
                orbPaused={Boolean(editingAgentVoiceModal || deleteAgentModalOpen)}
                themeMode={themeMode}
                centeredHero={false}
                draftInjection={composerDraftInjection}
                conversationId={activeConversationId}
                initialDraft={composerDraft}
                onDraftChange={handleComposerDraftChange}
              />
            </div>
          </>
        ) : (
          <>
            <div
              className="luma-center-scroll"
              style={{
                flex: 1,
                width: '100%',
                height: '100%',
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
                key={activeConversationId}
                ref={stageRef}
                aiState={aiState}
                isMobile={isMobile}
                themeMode={themeMode}
                hideEmptyPrompt={true}
                agentDisplayName={
                  authSession.agentCallName ||
                  (authSession.iwalletSuinsName
                    ? authSession.iwalletSuinsName.split('.')[0] || 'iWallet AI'
                    : 'iWallet AI')
                }
                wakeSubdomainLabel={wakeSubdomainLabel}
                messages={stageDisplayMessages}
                liveTranscript={liveTranscript}
                liveOutputText={liveOutputText}
                voiceStatus={voiceStatus}
                liveProgressRun={liveProgressRun}
                liveError={liveError}
                liveAvailable={liveAvailable}
                isLiveActive={isLiveActive}
                isStandbyWake={isStandbyWake}
                isLiveConnecting={isLiveConnecting}
                isLiveMuted={isLiveMuted}
                hasOverlayCards={Boolean(
                  pendingConfirmation ||
                    pendingOwnerSend ||
                    pendingTrustedRecipient ||
                    pendingSolanaPtbPolicy ||
                    pendingStellarZkIntent ||
                    pendingZkIntents.length > 0
                )}
                searchQuery={chatSearchOpen ? chatSearchQuery : ''}
                matchedTurnKeys={chatSearchOpen ? matchedChatTurnKeys : undefined}
                activeJumpTurnKey={chatSearchJumpTurnKey}
                jumpNonce={chatSearchJumpNonce}
                isSearchOpen={chatSearchOpen}
                viewingHistoricalWindow={Boolean(historicalWindowMessages)}
                isLoadingMessages={isHydratingThread || loadingArchiveWindow}
                onReturnToLatest={handleReturnToLatestFromStage}
                onCancelLiveTurn={stableCancelLiveTurn}
                activeArtStudioTurnKey={activeArtStudioTurnKey}
                onActivateArtStudioTurn={setActiveArtStudioTurnKey}
                onNftArtworkSelectionChange={handleNftArtworkSelectionChange}
                onA2UIAction={handleA2UIAction}
                renderTurnReceipts={renderTurnReceiptsCallback}
                renderActiveOverlayCards={renderActiveOverlayCardsCallback}
              />
            </div>

            {/* Bottom Floating Liquid-Glass Single-Pill Composer */}
            <div
              style={{
                position: 'absolute',
                bottom: isMobile ? 'calc(10px + env(safe-area-inset-bottom, 0px))' : 14,
                left: '50%',
                transform: 'translateX(-50%)',
                width: isMobile ? 'calc(100% - 20px)' : 'calc(100% - 36px)',
                maxWidth: 740,
                zIndex: 40,
              }}
            >
              {activeLiveTasks.length > 0 && (
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 6,
                    marginBottom: 8,
                    justifyContent: 'center',
                  }}
                >
                  {activeLiveTasks
                    .filter((t) => !t.parentTaskId)
                    .slice(-3)
                    .map((task) => (
                      <div
                        key={task.taskId}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 8,
                          padding: '4px 10px',
                          borderRadius: 999,
                          background: studioTheme.dividerPillBg,
                          border: `1px solid ${studioTheme.dividerPillBorder}`,
                          color: studioTheme.textPrimary,
                          fontSize: 12,
                        }}
                      >
                        <span>{task.narrationText || task.progressLabel || task.status}</span>
                        {task.cancellable && (
                          <button
                            type="button"
                            onClick={() => cancelLiveTask(task.taskId)}
                            style={{
                              background: studioTheme.sidebarHoverBg,
                              border: 'none',
                              borderRadius: 999,
                              color: studioTheme.textPrimary,
                              cursor: 'pointer',
                              fontSize: 11,
                              padding: '2px 7px',
                            }}
                          >
                            ✕ Cancel
                          </button>
                        )}
                      </div>
                    ))}
                </div>
              )}
              <ComposerBar
                audioPermission={audioPermission}
                requestingAudio={requestingAudio}
                onRequestAudio={stableRequestAudio}
                onStartVoice={stableStartVoice}
                onToggleMute={stableToggleLiveMute}
                onEndVoice={stableEndVoice}
                onInterruptSpeaking={stableInterruptVoice}
                onResumeVoice={stableResumeVoice}
                onRetryWakeLock={stableRetryWakeLock}
                onSendPrompt={stableSendPrompt}
                isAuthenticated={Boolean(authSession)}
                isMobile={isMobile}
                isSessionReady={isSessionReady}
                isLiveActive={isLiveActive}
                isLiveMuted={isLiveMuted}
                isStartingMic={isStartingMic}
                isStandbyWake={isStandbyWake}
                isLiveConnecting={isLiveConnecting}
                isLiveRecovering={isLiveRecovering}
                needsTapToResume={needsTapToResume}
                wakeLockStatus={wakeLockStatus}
                liveError={liveError}
                aiState={aiState}
                interactionLevelRef={interactionLevelRef}
                orbPaused={Boolean(editingAgentVoiceModal || deleteAgentModalOpen)}
                themeMode={themeMode}
                centeredHero={false}
                draftInjection={composerDraftInjection}
                conversationId={activeConversationId}
                initialDraft={composerDraft}
                onDraftChange={handleComposerDraftChange}
              />
            </div>
          </>
        )}
      </main>
      )}

      {/* MINIMAL POPOVER DRAWER: RISK SEAL */}
      {activeDrawer === 'seal' && (
        <div
          className="luma-drawer iw-light-adapt"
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
                background: '#d42b00',
                color: '#ffffff',
                border: '1px solid #d42b00',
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
          className="luma-drawer iw-light-adapt"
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
                    background: 'rgba(251, 52, 1, 0.14)',
                    border: '1px solid rgba(251, 52, 1, 0.42)',
                    color: '#ff8d69',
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
                  background: '#d42b00',
                  color: '#ffffff',
                  border: '1px solid #d42b00',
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
                  background: 'rgba(251, 52, 1, 0.08)',
                  border: '1px solid rgba(251, 52, 1, 0.28)',
                  borderRadius: 12,
                  padding: '10px 12px',
                  fontSize: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#94a3b8' }}>Vault Coins &amp; Activity:</span>
                  <a
                    href={`https://suiscan.xyz/testnet/account/${agentPortfolio.identityId}`}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: '#ff8d69', fontFamily: 'monospace', textDecoration: 'none' }}
                  >
                    {shortAddr(agentPortfolio.identityId)} ↗
                  </a>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#94a3b8' }}>Vault Object (IIdentityV2):</span>
                  <a
                    href={`https://suiscan.xyz/testnet/object/${agentPortfolio.identityId}`}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: '#ffb9a1', fontFamily: 'monospace', textDecoration: 'none' }}
                  >
                    Inspect Object ↗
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
                  Send from iWallet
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
                    background: '#d42b00',
                    border: '1px solid #d42b00',
                    color: '#ffffff',
                    borderRadius: 10,
                    padding: '9px 12px',
                    fontWeight: 600,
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
            background: 'rgba(14, 10, 9, 0.96)',
            border: '1px solid rgba(251, 52, 1, 0.28)',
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
                Multi-Rail Market, Solana Guard & NFT Terminal
              </span>
            </div>
            <button
              onClick={() => setActiveDrawer('none')}
              style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer' }}
            >
              ✕
            </button>
          </div>

          {/* 3-Tab Trader Mode Switcher: Tokens & DEX | Sui NFTs | Bonding Curves */}
          <div style={{ display: 'flex', gap: 6 }}>
            {(
              [
                ['tokens', '📈 Tokens & DEX'],
                ['solana', '⚡ Solana · CG'],
                ['nfts', '🖼️ Sui NFTs'],
                ['curves', '◈ Curves'],
              ] as const
            ).map(([tabKey, tabLabel]) => {
              const isTabActive = marketDrawerView === tabKey;
              return (
                <button
                  key={tabKey}
                  type="button"
                  onClick={() => setMarketDrawerView(tabKey)}
                  style={{
                    flex: 1,
                    background: isTabActive
                      ? 'linear-gradient(135deg, rgba(251, 52, 1, 0.26), rgba(179, 35, 0, 0.24))'
                      : 'rgba(255,255,255,0.03)',
                    border: isTabActive
                      ? '1px solid rgba(251, 52, 1, 0.56)'
                      : '1px solid rgba(255,255,255,0.08)',
                    color: isTabActive ? '#fff1ec' : '#94a3b8',
                    padding: '6px 10px',
                    borderRadius: 999,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {tabLabel}
                </button>
              );
            })}
          </div>

          {marketDrawerView === 'tokens' ? (
            <SuiMarketIntelTerminal
              mode="tokens"
              onAskCopilot={(prompt) => {
                setActiveDrawer('none');
                void sendVoiceOrChatPrompt(prompt);
              }}
            />
          ) : marketDrawerView === 'solana' ? (
            <SolanaRailPanel
              mode="terminal"
              isMobile={isMobile}
              userKey={workspaceUserKey || authSession.gmail || authSession.iwalletIdentityId || 'default'}
              passkeyPublicKey={authSession.passkeyPublicKey || null}
              onAskCopilot={(prompt) => {
                setActiveDrawer('none');
                void sendVoiceOrChatPrompt(prompt);
              }}
            />
          ) : marketDrawerView === 'nfts' ? (
            <NftKioskStudioPanel
              onAskCopilot={(prompt) => {
                setActiveDrawer('none');
                void sendVoiceOrChatPrompt(prompt);
              }}
              onPendingZkIntent={(intent) => {
                enqueuePendingZkIntents([intent]);
              }}
              onVaultRefresh={() => {
                void fetchAgentPortfolio();
              }}
            />
          ) : (
            <>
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
                  background: onlyMyAddress ? 'rgba(251, 52, 1, 0.18)' : 'rgba(255,255,255,0.03)',
                  border: onlyMyAddress
                    ? '1px solid rgba(251, 52, 1, 0.48)'
                    : '1px solid rgba(255,255,255,0.08)',
                  color: onlyMyAddress ? '#ff8d69' : '#94a3b8',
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
                  background: !onlyMyAddress ? 'rgba(251, 52, 1, 0.16)' : 'rgba(255,255,255,0.03)',
                  border: !onlyMyAddress
                    ? '1px solid rgba(251, 52, 1, 0.45)'
                    : '1px solid rgba(255,255,255,0.08)',
                  color: !onlyMyAddress ? '#ff8d69' : '#94a3b8',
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
                  background: '#d42b00',
                  color: '#ffffff',
                  border: '1px solid #d42b00',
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
                            ? 'linear-gradient(135deg, rgba(251, 52, 1, 0.28), rgba(179, 35, 0, 0.26))'
                            : 'rgba(255,255,255,0.04)',
                          border: isSel
                            ? '1px solid rgba(251, 52, 1, 0.56)'
                            : '1px solid rgba(255,255,255,0.08)',
                          color: isSel ? '#fff1ec' : '#94a3b8',
                          padding: '6px 12px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        ${t.token_symbol}{' '}
                        {isMine && <span style={{ color: '#ff5c2b' }}>★ </span>}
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
                          style={{ color: '#ff8d69', textDecoration: 'underline' }}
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
                          style={{ color: '#ffb9a1', textDecoration: 'underline' }}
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
                          style={{ color: '#ff5c2b', textDecoration: 'underline' }}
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
                          style={{ color: '#ffddd1', textDecoration: 'underline' }}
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
                          : 'rgba(251, 52, 1, 0.16)',
                      color: activeToken.status === 'ACTIVE_TUNNEL' ? '#34d399' : '#ff8d69',
                      border:
                        activeToken.status === 'ACTIVE_TUNNEL'
                          ? '1px solid rgba(52, 211, 153, 0.3)'
                          : '1px solid rgba(251, 52, 1, 0.4)',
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
                    <div style={{ fontSize: 12, fontWeight: 600, color: '#ff8d69', marginTop: 2 }}>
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
                    <div style={{ fontSize: 12, fontWeight: 600, color: '#ffb9a1', marginTop: 2 }}>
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
                    <span style={{ color: '#ff5c2b', fontWeight: 600 }}>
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
                        background: 'linear-gradient(90deg, #b32300, #fb3401, #ff8d69)',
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
                        chartTab === tab.id ? 'rgba(251, 52, 1, 0.18)' : 'rgba(255,255,255,0.03)',
                      border:
                        chartTab === tab.id
                          ? '1px solid rgba(251, 52, 1, 0.5)'
                          : '1px solid rgba(255,255,255,0.07)',
                      color: chartTab === tab.id ? '#fff1ec' : '#94a3b8',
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
                          background: 'rgba(251, 52, 1, 0.16)',
                          border: '1px solid rgba(251, 52, 1, 0.42)',
                          color: '#ff8d69',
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
                        color: '#ffb9a1',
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
                              ? 'rgba(251, 52, 1, 0.2)'
                              : 'rgba(255,255,255,0.05)',
                          border:
                            tradeAmountSui === preset
                              ? '1px solid rgba(251, 52, 1, 0.5)'
                              : '1px solid rgba(255,255,255,0.1)',
                          color: tradeAmountSui === preset ? '#ff8d69' : '#cbd5e1',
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
                      background: 'rgba(251, 52, 1, 0.14)',
                      color: '#ff8d69',
                      border: '1px solid rgba(251, 52, 1, 0.42)',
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
                      background: 'rgba(179, 35, 0, 0.18)',
                      color: '#ffb9a1',
                      border: '1px solid rgba(255, 92, 43, 0.36)',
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
                        ? '#d42b00'
                        : 'rgba(255,255,255,0.03)',
                      color: activeToken.isGraduated ? '#ffffff' : '#475569',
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
                                  ? 'rgba(251, 52, 1, 0.12)'
                                  : 'rgba(255, 255, 255, 0.02)',
                                border: isMyTx
                                  ? '1px solid rgba(251, 52, 1, 0.32)'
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
                                        : '#ff5c2b',
                                  }}
                                >
                                  {tr.side}
                                </strong>{' '}
                                {(Number(tr.sui_amount_mist) / 1_000_000_000).toFixed(3)} SUI •{' '}
                                <span style={{ color: isMyTx ? '#ff8d69' : '#94a3b8' }}>
                                  {isMyTx ? '👛 You' : shortAddr(tr.trader)}
                                </span>
                              </span>
                              {tr.tx_digest && (
                                <a
                                  href={`https://suiscan.xyz/testnet/tx/${tr.tx_digest}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  style={{
                                    color: '#ffb9a1',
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
            </>
          )}
        </div>
      )}

      {/* MINIMAL POPOVER DRAWER: EXECUTION LOGS */}
      {activeDrawer === 'logs' && (
        <div
          className="luma-drawer iw-light-adapt"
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
                    m.role === 'user' ? 'rgba(251, 52, 1, 0.12)' : 'rgba(255,255,255,0.03)',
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
                      <div key={ti} style={{ fontSize: 10, color: '#ffb9a1', fontFamily: 'monospace', marginTop: 4 }}>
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

      {/* Post-Google-Signup Onboarding (Terms + Market Updates Email) & Polymarket-Style Deposit Funds Modal */}
      {authSession &&
        hasVerifiedPasskey &&
        authSession.iwalletIdentityId &&
        authSession.iwalletSuinsName &&
        authSession.agentCallName &&
        !editingAgentVoiceModal && (
          <OnboardingFlowModal
            open={onboardingFlowOpen || !onboardingCompleted}
            initialStep={onboardingInitialStep}
            userEmail={authSession.gmail || null}
            userDisplayName={
              authSession.agentCallName ||
              authSession.googleName?.split(' ')[0] ||
              authSession.iwalletSuinsName?.split('.')[0] ||
              null
            }
            balanceLabel={portfolioSummary.totalBalanceLabel}
            suiDepositAddress={authSession.iwalletIdentityId || null}
            suiNetworkLabel={`Sui ${formatSuiNetworkLabel(chainNetworks.sui)}`}
            solanaDepositAddress={
              solanaVault.vaultData?.treasuryPda || solanaVault.ownerAddress || null
            }
            solanaClusterLabel={`Solana ${formatSolanaClusterLabel(chainNetworks.solana)}`}
            initialMarketEmailsOptIn={marketUpdateEmailsOptIn}
            initialCashWaitlist={cashOnrampWaitlist}
            isMobile={isMobile}
            onSavePreferences={handleSaveOnboardingPreferences}
            onClose={() => setOnboardingFlowOpen(false)}
          />
        )}

      {/* Multi-Chain Portfolio Overview Modal (opened from sidebar balance card; Settings gear opens Settings exclusively) */}
      {authSession && (
        <PortfolioOverviewModal
          open={portfolioModalOpen}
          userDisplayName={
            authSession.googleName ||
            authSession.agentCallName ||
            authSession.iwalletSuinsName?.split('.')[0] ||
            'Account'
          }
          userHandle={
            authSession.iwalletSuinsName ||
            (authSession.gmail ? authSession.gmail.split('@')[0] : undefined)
          }
          userAvatarUrl={authSession.googlePicture || null}
          totalUsd={portfolioSummary.totalUsd}
          suiTotalUsd={portfolioSummary.suiTotalUsd}
          solanaTotalUsd={portfolioSummary.solanaTotalUsd}
          suiNetworkLabel={formatSuiNetworkLabel(chainNetworks.sui)}
          solanaClusterLabel={formatSolanaClusterLabel(chainNetworks.solana)}
          assets={portfolioSummary.assets}
          loading={profileHoldingsLoading && allProfileBalances.length === 0}
          isMobile={isMobile}
          onRefresh={() => {
            void refreshProfileVaultData(chainNetworks.sui);
            void solanaVault.refreshSolVault();
          }}
          onOpenDeposit={() => {
            setOnboardingInitialStep('deposit');
            setOnboardingFlowOpen(true);
          }}
          onOpenVaultSettings={() => openSettings('vault', true)}
          onAskAiPortfolio={() => {
            navigateView('chat');
            void sendVoiceOrChatPrompt(
              'Show my multi-chain portfolio breakdown across Sui and Solana with visual charts and risk allocation'
            );
          }}
          onClose={() => setPortfolioModalOpen(false)}
        />
      )}

      {/* SIGN-UP ONBOARDING MODAL: PASSKEY PROFILE (OWNER) + IIDENTITYV2 + .IWALLET.SUI + VOICE NAME */}
      {authSession &&
        (!hasVerifiedPasskey ||
          !authSession.iwalletIdentityId ||
          !authSession.iwalletSuinsName ||
          !authSession.agentCallName ||
          editingAgentVoiceModal) && (
        <div
          className="luma-modal-overlay"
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
            className="luma-modal-card iw-light-adapt"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 465,
              maxHeight: '90dvh',
              overflowY: 'auto',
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
                    ? 'Name your assistant'
                    : 'Edit assistant name'}
                </div>
                <div
                  style={{
                    fontSize: 12.5,
                    color: 'rgba(255, 247, 237, 0.72)',
                    marginTop: 5,
                    lineHeight: 1.48,
                  }}
                >
                  {!authSession.iwalletIdentityId || !authSession.iwalletSuinsName ? (
                    <>
                      Pick one unique name — you can call your assistant by this name and friends can send money to{' '}
                      <strong>@{deriveUnifiedSuiNSLabel(agentCallNameInput) || 'name'}</strong>.
                    </>
                  ) : (
                    <>
                      Update your assistant&apos;s name or how it is pronounced. Your balance stays safe.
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

            <form
              onSubmit={handleProvisionIWallet}
              style={{ display: 'flex', flexDirection: 'column', gap: 13 }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <label style={{ fontSize: 11.5, fontWeight: 700, color: '#fed7aa' }}>
                    1. Assistant Name &amp; Username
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
                          ✓ Keeping current username (@{deriveUnifiedSuiNSLabel(authSession.iwalletSuinsName)}).
                        </div>
                      )}
                    {nameAvailability.status === 'checking' && (
                      <div style={{ fontSize: 11, color: '#fcd34d' }}>
                        Checking if @{deriveUnifiedSuiNSLabel(agentCallNameInput) || 'name'} is available…
                      </div>
                    )}
                    {nameAvailability.status === 'available' &&
                      nameAvailability.checkedLabel === deriveUnifiedSuiNSLabel(agentCallNameInput) && (
                        <div style={{ fontSize: 11, color: '#6ee7b7', fontWeight: 600 }}>
                          ✓ @{nameAvailability.checkedLabel} is available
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
                              style={{ color: '#ff8d69', textDecoration: 'underline', fontWeight: 600 }}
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

              {!authSession.iwalletIdentityId && (
                <div
                  style={{
                    fontSize: 11,
                    color: 'rgba(255, 247, 237, 0.64)',
                    lineHeight: 1.45,
                    background: 'rgba(16, 185, 129, 0.08)',
                    border: '1px solid rgba(52, 211, 153, 0.25)',
                    borderRadius: 12,
                    padding: '9px 12px',
                  }}
                >
                  🔐 Your ZK private key is generated and kept strictly on this device — never stored on our servers. You can export an encrypted <code>.iwallet-key.json</code> backup anytime in <strong>Settings → Security</strong> to import it onto another device.
                </div>
              )}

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
                        : '#d42b00',
                      border: isBlockedByCheck
                        ? '1px solid rgba(253, 164, 175, 0.35)'
                        : '1px solid #d42b00',
                      color: '#ffffff',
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
                        <span>Setting up &ldquo;{agentCallNameInput.trim() || 'Assistant'}&rdquo;…</span>
                      </>
                    ) : (
                      <span>
                        {!authSession.iwalletSuinsName
                          ? 'Continue'
                          : isRenameFlow
                            ? 'Save New Name'
                            : 'Save Changes'}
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

      {/* DELETE AGENT & MOVE ASSETS MODAL (Passkey-Authenticated Vault Sweep + SuiNS Leaf Release) */}
      {deleteAgentModalOpen && authSession && Boolean(authSession.iwalletIdentityId) && (
        <div
          className="luma-modal-overlay"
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
            className="luma-modal-card iw-light-adapt"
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
                  Remove Assistant &amp; Move Balance
                </div>
                <div style={{ fontSize: 12, color: 'rgba(255, 247, 237, 0.72)', marginTop: 4, lineHeight: 1.45 }}>
                  Frees up <strong>@{deriveUnifiedSuiNSLabel(authSession.iwalletSuinsName || '') || 'your username'}</strong> so you can pick a fresh name anytime.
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

              {deleteVaultLoading && deleteVaultHoldings.length === 0 && (
                <ShimmerListRows count={2} dark compact label="Checking vault holdings" />
              )}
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
                          color: '#ff8d69',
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
                      background: '#d42b00',
                      border: '1px solid #d42b00',
                      color: '#ffffff',
                      borderRadius: 12,
                      padding: '11px 16px',
                      fontSize: 13,
                      fontWeight: 600,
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

      {/* Desktop Right-Side Live Intelligence Rail (Floating Rounded Liquid-Glass Card) */}
      {!isMobile && !isSettingsView && (marketTickerEnabled || liveWireWatcherFocus) && (
        <div
          style={{
            height: '100%',
            padding: '12px 12px 12px 0',
            boxSizing: 'border-box',
            flexShrink: 0,
            zIndex: 20,
            display: 'flex',
          }}
        >
          <MarketNewsMarquee
            enabled={marketTickerEnabled}
            layout="sidebar"
            isMobile={false}
            watcherFocus={liveWireWatcherFocus}
            recentWatcherAlerts={notificationInbox}
            marketAlertsEnabled={marketAlertsEnabled}
            onToggleMarketAlerts={(next) => void handleToggleMarketPref('marketAlertsEnabled', next)}
            onChangeWatcherFocus={setLiveWireWatcherFocus}
            onOpenTreasury={(chain) => {
              if (chain === 'stellar') {
                setVaultChainTab('stellar');
                openSettings('vault', true);
                return;
              }
              if (chain) setTreasuryRail(chain);
              openSettings('treasury', true);
            }}
            onOpenFullWatchersSettings={() => openSettings('watchers', true)}
            onSelectPrompt={(prompt) => {
              navigateView('chat');
              void sendVoiceOrChatPrompt(prompt);
            }}
          />
        </div>
      )}
    </div>
  );
}
