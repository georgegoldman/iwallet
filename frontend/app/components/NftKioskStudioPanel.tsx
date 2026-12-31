'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { backendFetch } from '../lib/backendFetch';
import { getBackendBaseUrl } from '../lib/googleAuth';
import { getSuiExplorerBaseUrlClient } from '../utils/constants';
import type { PendingZkIntentClient } from '../lib/zkClient';
import {
  DICEBEAR_PALETTES,
  formatProjectUrlHost,
  getFallbackNftArtworkUrl,
  normalizeClientProjectUrl,
  resolveDiceBearDisplayUrl,
  type DiceBearFormat,
  type DiceBearStyleSlug,
  type ExpressionAnimationPresetId,
  type ExpressionMotionMode,
  type NftArtworkSelection,
  type UploadedArtAssetClient,
} from '../lib/dicebearCatalog';
import NftArtStudioCard from './NftArtStudioCard';
import { ShimmerListRows, ShimmerStatGrid } from './ShimmerSkeleton';
import NftAvatarDeckModal from './NftAvatarDeckModal';
import SuiMarketIntelTerminal from './SuiMarketIntelTerminal';
import AppleOptionPicker from './AppleOptionPicker';

type StudioSubTab = 'kiosk' | 'marketplace' | 'launch' | 'pulse';

type TemplateKind =
  | 'collectible_pfp'
  | 'event_ticket'
  | 'membership_pass'
  | 'gaming_asset'
  | 'soulbound_badge'
  | 'custom';

type MintAccessMode = 'community' | 'private' | 'policy_gated';

function defaultMintAccessForTemplate(kind: TemplateKind): MintAccessMode {
  return kind === 'membership_pass' || kind === 'soulbound_badge' || kind === 'custom'
    ? 'private'
    : 'community';
}

function mintAccessBadgeInfo(c: any): { label: string; bg: string; border: string; color: string } {
  const mode: MintAccessMode = (c.mintAccess || c.mintPolicy?.accessMode || (c.mint_paused ? 'private' : 'community')) as MintAccessMode;
  const paused = Boolean(c.mintPolicy?.paused ?? (mode === 'community' && c.mint_paused));
  if (c.soldOut) {
    return {
      label: 'Sold Out',
      bg: 'rgba(239,68,68,0.16)',
      border: 'rgba(239,68,68,0.4)',
      color: 'var(--hig-red)',
    };
  }
  if (mode === 'private') {
    return {
      label: '🔒 Private · Creator Only',
      bg: 'rgba(148,163,184,0.14)',
      border: 'rgba(148,163,184,0.38)',
      color: 'var(--hig-label-secondary)',
    };
  }
  if (mode === 'policy_gated') {
    if (paused) {
      return {
        label: '⏸ Policy · Paused',
        bg: 'rgba(245,158,11,0.16)',
        border: 'rgba(245,158,11,0.4)',
        color: '#fcd34d',
      };
    }
    return {
      label: '🛡️ Policy-Gated',
      bg: 'rgba(139,92,246,0.18)',
      border: 'rgba(167,139,250,0.45)',
      color: '#ddd6fe',
    };
  }
  if (paused) {
    return {
      label: '⏸ Community · Paused',
      bg: 'rgba(245,158,11,0.16)',
      border: 'rgba(245,158,11,0.4)',
      color: '#fcd34d',
    };
  }
  return {
    label: '🌐 Community Mint',
    bg: 'var(--hig-green-soft)',
    border: 'rgba(16,185,129,0.4)',
    color: 'var(--hig-green)',
  };
}

interface CustomFieldDraft {
  name: string;
  type: 'string' | 'u64' | 'bool' | 'address';
  defaultValue: string;
}

interface NftKioskStudioPanelProps {
  onAskCopilot?: (prompt: string) => void;
  onPendingZkIntent?: (intent: PendingZkIntentClient) => void;
  onVaultRefresh?: () => void;
}

function shortHex(id?: string | null): string {
  if (!id) return '';
  return id.length > 14 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id;
}

function custodyBadge(state: string): { label: string; bg: string; color: string; border: string } {
  switch (state) {
    case 'KIOSK_LOCKED':
      return {
        label: '🔒 Kiosk Locked',
        bg: 'var(--hig-tint-soft)',
        color: 'var(--hig-tint)',
        border: 'var(--hig-tint-border)',
      };
    case 'KIOSK_PLACED':
      return {
        label: '📦 In Kiosk',
        bg: 'rgba(255, 92, 43, 0.14)',
        color: 'var(--hig-tint)',
        border: 'rgba(255, 92, 43, 0.4)',
      };
    case 'LISTED':
      return {
        label: '🏷️ Listed',
        bg: 'rgba(52,211,153,0.16)',
        color: 'var(--hig-green)',
        border: 'rgba(52,211,153,0.42)',
      };
    case 'EXCLUSIVE_LISTED':
      return {
        label: '🎟️ Exclusive Offer',
        bg: 'var(--hig-tint-soft)',
        color: 'var(--hig-tint)',
        border: 'var(--hig-tint-border)',
      };
    default:
      return {
        label: '🔓 Wallet',
        bg: 'rgba(148,163,184,0.14)',
        color: 'var(--hig-label-secondary)',
        border: 'rgba(148,163,184,0.32)',
      };
  }
}

function templateLabel(kind?: string): string {
  switch (kind) {
    case 'event_ticket':
      return '🎫 Event Ticket';
    case 'membership_pass':
      return '🪪 Membership Pass';
    case 'gaming_asset':
      return '⚔️ Gaming Asset';
    case 'soulbound_badge':
      return '🛡️ Soulbound';
    case 'custom':
      return '🧩 Custom Move';
    default:
      return '🎨 Collectible';
  }
}

const FALLBACK_TEMPLATES: Array<{ kind: TemplateKind; title: string; tagline: string }> = [
  { kind: 'collectible_pfp', title: 'Collectible / PFP', tagline: 'Art, PFPs, traits & DOF accessories' },
  { kind: 'event_ticket', title: 'Event Ticket', tagline: 'Venue, date, seat, check-in & redeem' },
  { kind: 'membership_pass', title: 'Membership Pass', tagline: 'Tiers, expiry renewal & points' },
  { kind: 'gaming_asset', title: 'Gaming Asset', tagline: 'Level, XP, power & equipment slots' },
  { kind: 'soulbound_badge', title: 'Soulbound Badge', tagline: 'Non-transferable on-chain credential' },
  { kind: 'custom', title: 'Custom Schema', tagline: 'Define typed Move fields & events' },
];

/**
 * Pure Agent-First NFT & Sui Kiosk Studio Drawer.
 *
 * Architectural invariant (Layer 4 — Zero Mutating REST):
 * - Uses ONLY 3 read-only GET endpoints (`/api/nft-studio/{templates,portfolio,marketplace}`)
 *   to render live Kiosk, NFT, Marketplace, and Move 2024 template catalogs.
 * - Every single action (preview/launch bespoke Move 2024 contracts, mint, Kiosk lock/place/take,
 *   manipulate traits/accessories, domain actions like check-in/redeem/renew/level-up/revoke,
 *   list, delist, purchase, withdraw profits, transfer, burn) dispatches directly to the
 *   iWallet Orchestrator via `onAskCopilot` so execution runs strictly through MCP tools.
 */
export default function NftKioskStudioPanel({
  onAskCopilot,
}: NftKioskStudioPanelProps) {
  const [subTab, setSubTab] = useState<StudioSubTab>('kiosk');
  const [loading, setLoading] = useState(false);

  // Read-only display state
  const [portfolio, setPortfolio] = useState<any | null>(null);
  const [marketplace, setMarketplace] = useState<any | null>(null);
  const [templateCatalog, setTemplateCatalog] = useState<any | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Generic Move 2024 Contract Designer state
  const [templateKind, setTemplateKind] = useState<TemplateKind>('event_ticket');
  const [deploymentMode, setDeploymentMode] = useState<'dedicated_contract' | 'shared_fast'>(
    'dedicated_contract'
  );
  const [collName, setCollName] = useState('');
  const [collSymbol, setCollSymbol] = useState('');
  const [collDesc, setCollDesc] = useState('');
  const [collProjectUrl, setCollProjectUrl] = useState('');
  const [collMaxSupply, setCollMaxSupply] = useState('100');
  const [collMintPrice, setCollMintPrice] = useState('0');
  const [collRoyaltyPct, setCollRoyaltyPct] = useState('5');
  const [collLockDefault, setCollLockDefault] = useState(true);
  const [collMutable, setCollMutable] = useState(true);

  // Collection Mint Access & Authorization Policy state
  const [collMintAccess, setCollMintAccess] = useState<MintAccessMode>('community');
  const [collMintAccessCustom, setCollMintAccessCustom] = useState(false);
  const [collAllowlist, setCollAllowlist] = useState('');
  const [collInviteCode, setCollInviteCode] = useState('');
  const [collReqCollection, setCollReqCollection] = useState('');
  const [collReqMinCount, setCollReqMinCount] = useState('1');
  const [collMinSuiBalance, setCollMinSuiBalance] = useState('');
  const [collRequireSuiNs, setCollRequireSuiNs] = useState(false);
  const [collMaxPerWallet, setCollMaxPerWallet] = useState('');
  const [collPolicySummary, setCollPolicySummary] = useState('');
  const [collMetadataMode, setCollMetadataMode] = useState<'minter_customizable' | 'official_locked'>(
    'minter_customizable'
  );
  const [collBlindReveal, setCollBlindReveal] = useState(false);
  const [collBlindPlaceholderName, setCollBlindPlaceholderName] = useState('');
  const [collBlindPlaceholderImg, setCollBlindPlaceholderImg] = useState('');
  const [collUsePhases, setCollUsePhases] = useState(false);
  const [collPhases, setCollPhases] = useState<
    Array<{
      name: string;
      priceSui: string;
      maxPerWallet: string;
      phaseSupplyCap: string;
      allowlist: string;
      inviteCode: string;
      requiredCollectionRef: string;
    }>
  >([
    {
      name: 'OG Allowlist',
      priceSui: '0',
      maxPerWallet: '1',
      phaseSupplyCap: '50',
      allowlist: '',
      inviteCode: '',
      requiredCollectionRef: '',
    },
    {
      name: 'Public',
      priceSui: '0.5',
      maxPerWallet: '3',
      phaseSupplyCap: '',
      allowlist: '',
      inviteCode: '',
      requiredCollectionRef: '',
    },
  ]);

  // Archetype-specific defaults
  const [eventVenue, setEventVenue] = useState('Landmark Centre');
  const [eventSeatSection, setEventSeatSection] = useState('VIP');
  const [passTier, setPassTier] = useState('Founder');
  const [passPerks, setPassPerks] = useState('VIP Lounge + Early Access');
  const [gameClass, setGameClass] = useState('Cyber Ronin');
  const [credentialType, setCredentialType] = useState('Hackathon Winner');
  const [customFields, setCustomFields] = useState<CustomFieldDraft[]>([
    { name: 'vault_serial', type: 'string', defaultValue: 'SUI-001' },
    { name: 'score', type: 'u64', defaultValue: '100' },
  ]);

  // Mint builder state (Contract Studio)
  const [mintCollectionRef, setMintCollectionRef] = useState('');
  const [mintName, setMintName] = useState('');
  const [mintDescription, setMintDescription] = useState('');
  const [mintTier, setMintTier] = useState('Rare');
  const [mintTraits, setMintTraits] = useState('rarity=Rare, edition=Genesis');
  const [mintQty, setMintQty] = useState('1');
  const [mintProjectUrl, setMintProjectUrl] = useState('');
  const [mintLock, setMintLock] = useState(true);
  const [mintRecipient, setMintRecipient] = useState('');
  const [mintInviteCode, setMintInviteCode] = useState('');

  // Community Launchpad inline per-collection customizer state (any user minting from any launched collection)
  const [launchpadMintCollId, setLaunchpadMintCollId] = useState<string | null>(null);
  const [launchpadMintName, setLaunchpadMintName] = useState('');
  const [launchpadMintDesc, setLaunchpadMintDesc] = useState('');
  const [launchpadMintProjectUrl, setLaunchpadMintProjectUrl] = useState('');
  const [launchpadMintTier, setLaunchpadMintTier] = useState('Standard');
  const [launchpadMintTraits, setLaunchpadMintTraits] = useState('');
  const [launchpadMintQty, setLaunchpadMintQty] = useState('1');
  const [launchpadMintLock, setLaunchpadMintLock] = useState(true);
  const [launchpadMintInviteCode, setLaunchpadMintInviteCode] = useState('');
  const [launchpadCustomArtMode, setLaunchpadCustomArtMode] = useState<'collection' | 'custom'>('collection');
  const [launchpadArtworkSelection, setLaunchpadArtworkSelection] = useState<NftArtworkSelection | null>(null);
  const [launchpadDeckCollection, setLaunchpadDeckCollection] = useState<any | null>(null);
  const [launchpadCollectionUnitPicks, setLaunchpadCollectionUnitPicks] = useState<Array<string | null>>([]);

  // DiceBear Studio & Custom Collection Artwork Selection
  const [artworkSelection, setArtworkSelection] = useState<NftArtworkSelection | null>(null);

  // Per-collection inline website URL editor (My Launched Collections)
  const [editingCollLinkId, setEditingCollLinkId] = useState<string | null>(null);
  const [editingCollLinkUrl, setEditingCollLinkUrl] = useState('');

  // Per-collection inline Mint Access & Policy editor (My Launched Collections)
  const [editingCollPolicyId, setEditingCollPolicyId] = useState<string | null>(null);
  const [editPolicyAccess, setEditPolicyAccess] = useState<MintAccessMode>('community');
  const [editPolicyAllowlist, setEditPolicyAllowlist] = useState('');
  const [editPolicyInviteCode, setEditPolicyInviteCode] = useState('');
  const [editPolicyReqCollection, setEditPolicyReqCollection] = useState('');
  const [editPolicyMinSui, setEditPolicyMinSui] = useState('');
  const [editPolicyMaxWallet, setEditPolicyMaxWallet] = useState('');
  const [editPolicyRequireSuiNs, setEditPolicyRequireSuiNs] = useState(false);
  const [editPolicySummary, setEditPolicySummary] = useState('');

  // Per-NFT inline prompt drawer
  const [activeNftId, setActiveNftId] = useState<string | null>(null);
  const [activeAction, setActiveAction] = useState<'list' | 'manipulate' | 'transfer' | 'domain' | null>(null);
  const [listPriceSui, setListPriceSui] = useState('0.5');
  const [listExclusiveBuyer, setListExclusiveBuyer] = useState('');
  const [transferTo, setTransferTo] = useState('');
  const [editTier, setEditTier] = useState('');
  const [editTraits, setEditTraits] = useState('');
  const [accSlot, setAccSlot] = useState('');
  const [accName, setAccName] = useState('');
  const [domainParam, setDomainParam] = useState('');

  const dispatchToAgent = useCallback(
    (prompt: string) => {
      onAskCopilot?.(prompt);
    },
    [onAskCopilot]
  );

  const loadTemplates = useCallback(async () => {
    try {
      const res = await fetch(`${getBackendBaseUrl()}/api/nft-studio/templates`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        setTemplateCatalog(data);
        if (data?.defaultDeploymentMode === 'shared_fast') {
          setDeploymentMode('shared_fast');
        }
      }
    } catch {
      // ignore offline
    }
  }, []);

  const loadPortfolio = useCallback(async () => {
    setLoading(true);
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/nft-studio/portfolio`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        setPortfolio(data);
        if (!mintCollectionRef && Array.isArray(data?.collections) && data.collections[0]?.collection_id) {
          setMintCollectionRef(data.collections[0].collection_id);
        }
      }
    } catch {
      // ignore offline
    } finally {
      setLoading(false);
    }
  }, [mintCollectionRef]);

  const loadMarketplace = useCallback(async (search?: string) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (search?.trim()) qs.set('search', search.trim());
      const res = await backendFetch(
        `${getBackendBaseUrl()}/api/nft-studio/marketplace${qs.toString() ? `?${qs.toString()}` : ''}`,
        { cache: 'no-store' }
      );
      if (res.ok) {
        setMarketplace(await res.json());
      }
    } catch {
      // ignore offline
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  useEffect(() => {
    if (subTab === 'kiosk') {
      void loadPortfolio();
    } else if (subTab === 'launch') {
      void loadPortfolio();
      void loadMarketplace();
    } else if (subTab === 'marketplace') {
      void loadPortfolio();
      void loadMarketplace(searchQuery);
    }
  }, [subTab, loadPortfolio, loadMarketplace, searchQuery]);

  const buildArtworkSpecClause = (selection: NftArtworkSelection | null = artworkSelection) => {
    if (!selection) return '';
    if (selection.mode === 'upload' && selection.uploadedAssets.length > 0) {
      const pickedUrls =
        selection.selectedCustomImageUrls && selection.selectedCustomImageUrls.length > 0
          ? selection.selectedCustomImageUrls
          : selection.uploadedAssets.map((a) => a.url);
      return `customImageUrls=${JSON.stringify(pickedUrls)}`;
    }
    const parts = [
      `dicebearStyle="${selection.dicebearStyle}"`,
      `dicebearSeedPrefix="${selection.dicebearSeedPrefix}"`,
      `dicebearPaletteId="${selection.dicebearPaletteId}"`,
      `dicebearBackground="${selection.dicebearBackground}"`,
      `dicebearFormat="${selection.dicebearFormat}"`,
      `dicebearAnimated=${selection.dicebearAnimated}`,
    ];
    if (selection.dicebearEditionSeeds && selection.dicebearEditionSeeds.length > 0) {
      parts.push(`dicebearEditionSeeds=${JSON.stringify(selection.dicebearEditionSeeds)}`);
    }
    if (selection.expressionPreset) {
      parts.push(`expressionPreset="${selection.expressionPreset}"`);
    }
    if (selection.expressionMotion) {
      parts.push(`expressionMotion="${selection.expressionMotion}"`);
    }
    if (typeof selection.expressionSpeed === 'number') {
      parts.push(`expressionSpeed=${selection.expressionSpeed}`);
    }
    if (selection.expressionCustomFrames && selection.expressionCustomFrames.length >= 2) {
      parts.push(`expressionCustomFrames=${JSON.stringify(selection.expressionCustomFrames)}`);
    }
    return parts.join(', ');
  };

  const buildContractSpecText = () => {
    const cleanName = collName.trim() || `My ${templateKind.replace(/_/g, ' ')}`;
    const parts: string[] = [
      `name="${cleanName}"`,
      ...(collSymbol.trim() ? [`symbol="${collSymbol.trim().toUpperCase()}"`] : []),
      `templateKind="${templateKind}"`,
      `deploymentMode="${deploymentMode}"`,
      `mintAccess="${collMintAccess}"`,
      `maxSupply=${Number(collMaxSupply || 0)}`,
      `mintPriceSui=${Number(collMintPrice || 0)}`,
    ];
    if (collMintAccess === 'policy_gated') {
      if (collAllowlist.trim()) parts.push(`allowlist="${collAllowlist.trim()}"`);
      if (collInviteCode.trim()) parts.push(`inviteCode="${collInviteCode.trim()}"`);
      if (collReqCollection.trim()) {
        parts.push(`requiredCollectionRef="${collReqCollection.trim()}"`);
        if (Number(collReqMinCount || 1) > 1) {
          parts.push(`requiredNftMinCount=${Math.max(1, Math.floor(Number(collReqMinCount)))}`);
        }
      }
      if (Number(collMinSuiBalance || 0) > 0) parts.push(`minSuiBalance=${Number(collMinSuiBalance)}`);
      if (collRequireSuiNs) parts.push('requireSuiNsHandle=true');
      if (collPolicySummary.trim()) parts.push(`policySummary="${collPolicySummary.trim()}"`);
    }
    if (collMintAccess !== 'private' && Number(collMaxPerWallet || 0) > 0) {
      parts.push(`maxPerWallet=${Math.max(1, Math.floor(Number(collMaxPerWallet)))}`);
    }
    parts.push(`metadataMode="${collMetadataMode}"`);
    if (collBlindReveal) {
      const brObj: Record<string, any> = { enabled: true };
      if (collBlindPlaceholderName.trim()) brObj.placeholderName = collBlindPlaceholderName.trim();
      if (collBlindPlaceholderImg.trim()) brObj.placeholderImageUrl = collBlindPlaceholderImg.trim();
      parts.push(`blindReveal=${JSON.stringify(brObj)}`);
    }
    if (collUsePhases && collPhases.length > 0) {
      const cleanPhases = collPhases
        .filter((p) => p.name.trim())
        .map((p) => ({
          name: p.name.trim(),
          priceSui: Math.max(0, Number(p.priceSui || 0)),
          ...(Number(p.maxPerWallet || 0) > 0
            ? { maxPerWallet: Math.floor(Number(p.maxPerWallet)) }
            : {}),
          ...(Number(p.phaseSupplyCap || 0) > 0
            ? { phaseSupplyCap: Math.floor(Number(p.phaseSupplyCap)) }
            : {}),
          ...(p.allowlist.trim() ? { allowlist: p.allowlist.trim() } : {}),
          ...(p.inviteCode.trim() ? { inviteCode: p.inviteCode.trim() } : {}),
          ...(p.requiredCollectionRef.trim()
            ? { requiredCollectionRef: p.requiredCollectionRef.trim() }
            : {}),
        }));
      if (cleanPhases.length > 0) {
        parts.push(`mintPhases=${JSON.stringify(cleanPhases)}`);
      }
    }
    if (templateKind !== 'soulbound_badge') {
      parts.push(`royaltyPct=${Number(collRoyaltyPct || 0)}`);
      parts.push(`lockInKioskDefault=${collLockDefault}`);
    } else {
      parts.push('transferable=false');
    }
    parts.push(`mutableMetadata=${collMutable}`);
    if (collDesc.trim()) parts.push(`description="${collDesc.trim()}"`);
    const cleanCollUrl = normalizeClientProjectUrl(collProjectUrl);
    if (cleanCollUrl) parts.push(`projectUrl="${cleanCollUrl}"`);
    const artClause = buildArtworkSpecClause();
    if (artClause) parts.push(artClause);

    if (templateKind === 'event_ticket') {
      parts.push(`templateConfig={event_name:"${cleanName}", venue:"${eventVenue}", seat_section:"${eventSeatSection}"}`);
    } else if (templateKind === 'membership_pass') {
      parts.push(`templateConfig={membership_tier:"${passTier}", perks:"${passPerks}"}`);
    } else if (templateKind === 'gaming_asset') {
      parts.push(`templateConfig={class_name:"${gameClass}"}`);
    } else if (templateKind === 'soulbound_badge') {
      parts.push(`templateConfig={credential_type:"${credentialType}"}`);
    } else if (templateKind === 'custom') {
      const validFields = customFields.filter((f) => f.name.trim());
      if (validFields.length > 0) {
        parts.push(`customFields=${JSON.stringify(validFields)}`);
      }
    }
    return parts.join(', ');
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    background: 'rgba(5,7,12,0.75)',
    border: '1px solid var(--hig-separator)',
    borderRadius: 8,
    color: 'var(--hig-label)',
    fontSize: 11,
    padding: '6px 8px',
    outline: 'none',
  };

  const smallBtnStyle = (bg: string, border: string, color: string): React.CSSProperties => ({
    background: bg,
    border: `1px solid ${border}`,
    color,
    borderRadius: 8,
    padding: '5px 9px',
    fontSize: 10.5,
    fontWeight: 700,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  });

  const templates = Array.isArray(templateCatalog?.templates) && templateCatalog.templates.length > 0
    ? templateCatalog.templates
    : FALLBACK_TEMPLATES;

  const isSoulboundSelected = templateKind === 'soulbound_badge';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, height: '100%' }}>
      {/* Sub-Navigation Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div
          style={{
            display: 'inline-flex',
            background: 'var(--hig-surface-secondary)',
            border: '1px solid var(--hig-separator)',
            borderRadius: 10,
            padding: 3,
            gap: 3,
          }}
        >
          {(
            [
              { id: 'kiosk', label: '🏛️ My Kiosk' },
              { id: 'marketplace', label: '🚀 Launchpad & Market' },
              { id: 'launch', label: '🛠️ Contract Studio' },
              { id: 'pulse', label: '📊 Market Pulse' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              style={{
                borderRadius: 7,
                padding: '5px 10px',
                fontSize: 11,
                fontWeight: 700,
                border: subTab === t.id ? '1px solid var(--hig-tint-border)' : '1px solid transparent',
                background: subTab === t.id ? 'var(--hig-tint-soft)' : 'transparent',
                color: subTab === t.id ? '#fff1ec' : 'rgba(255,255,255,0.58)',
                cursor: 'pointer',
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() =>
              dispatchToAgent(
                `Show me all DiceBear NFT art categories and styles curated for ${templateKind.replace(/_/g, ' ')} so I can pick a style or upload my own NFT collection`
              )
            }
            style={smallBtnStyle(
              'var(--hig-tint-soft)',
              'var(--hig-tint-border)',
              '#fff1ec'
            )}
          >
            ✦ Ask AI Art Studio
          </button>
          <span
            style={{
              fontSize: 9.5,
              fontWeight: 700,
              color: '#86efac',
              background: 'var(--hig-green-soft)',
              border: '1px solid var(--hig-green-border)',
              borderRadius: 999,
              padding: '3px 8px',
            }}
          >
            MCP Agent-First
          </span>
          {subTab !== 'pulse' && (
            <button
              type="button"
              onClick={() => {
                if (subTab === 'marketplace') void loadMarketplace(searchQuery);
                else void loadPortfolio();
              }}
              style={smallBtnStyle('rgba(255,255,255,0.06)', 'rgba(255,255,255,0.14)', '#e2e8f0')}
            >
              {loading ? 'Refreshing…' : '↻ Refresh'}
            </button>
          )}
        </div>
      </div>

      {/* TAB 1: MY KIOSK */}
      {subTab === 'kiosk' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, overflowY: 'auto' }}>
          {loading && !portfolio && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <ShimmerStatGrid cols={3} dark />
              <ShimmerListRows count={3} dark compact label="Loading Sui Kiosk NFTs" />
            </div>
          )}
          <div
            style={{
              background: 'var(--hig-surface)',
              border: '1px solid var(--hig-separator)',
              borderRadius: 12,
              padding: 12,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div>
              <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--hig-label)' }}>
                Personal Sui Kiosk {portfolio?.kiosk?.kioskId ? `(${shortHex(portfolio.kiosk.kioskId)})` : '(Auto-created on first launch/mint)'}
              </div>
              <div style={{ fontSize: 10.5, color: 'rgba(255,255,255,0.65)', marginTop: 2 }}>
                NFTs: {portfolio?.counts?.totalNfts ?? 0} · Locked: {portfolio?.counts?.locked ?? 0} · Listed:{' '}
                {portfolio?.counts?.listed ?? 0} · Withdrawable Profits:{' '}
                <strong style={{ color: 'var(--hig-green)' }}>{portfolio?.kiosk?.profitsSui ?? 0} SUI</strong>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => dispatchToAgent('Inspect my Sui Kiosk, NFTs, and withdrawable royalties')}
                style={smallBtnStyle('var(--hig-tint-soft)', 'var(--hig-tint-border)', '#ffddd1')}
              >
                Ask Agent to Inspect
              </button>
              <button
                type="button"
                onClick={() => dispatchToAgent('Withdraw all my Sui Kiosk sales profits and NFT collection royalties into my iWallet vault')}
                style={smallBtnStyle('var(--hig-green-soft)', 'rgba(16,185,129,0.42)', '#6ee7b7')}
              >
                💰 Withdraw Profits (MCP)
              </button>
            </div>
          </div>

          {/* My Launched Collections Management Strip */}
          {Array.isArray(portfolio?.collections) && portfolio.collections.length > 0 && (
            <div
              style={{
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
                borderRadius: 12,
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--hig-label)' }}>
                  My Launched Collections ({portfolio.collections.length})
                </div>
                <button
                  type="button"
                  onClick={() => setSubTab('launch')}
                  style={smallBtnStyle('var(--hig-tint-soft)', 'var(--hig-tint-border)', '#ffddd1')}
                >
                  + Launch Another
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {portfolio.collections.map((c: any) => (
                  <div
                    key={c.collection_id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                      padding: '7px 9px',
                      borderRadius: 9,
                      background: 'rgba(5,7,12,0.55)',
                      border: '1px solid var(--hig-separator)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <img
                        src={
                          c.image_url && !String(c.image_url).includes('iwallet.sui/nft/')
                            ? resolveDiceBearDisplayUrl(c.image_url)
                            : getFallbackNftArtworkUrl(c.name, c.template_kind)
                        }
                        alt={c.name}
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: 7,
                          objectFit: 'cover',
                          border: '1px solid var(--hig-tint-border)',
                        }}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 11.5, fontWeight: 800, color: '#fff', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span>
                            {c.name} <span style={{ color: 'var(--hig-label-tertiary)', fontWeight: 600 }}>({c.symbol})</span>
                          </span>
                          {(() => {
                            const badge = mintAccessBadgeInfo(c);
                            return (
                              <span
                                style={{
                                  fontSize: 9,
                                  fontWeight: 700,
                                  padding: '1.5px 6px',
                                  borderRadius: 999,
                                  background: badge.bg,
                                  color: badge.color,
                                  border: `1px solid ${badge.border}`,
                                }}
                              >
                                {badge.label}
                              </span>
                            );
                          })()}
                          {c.metadataMode === 'official_locked' && (
                            <span
                              style={{
                                fontSize: 8.5,
                                fontWeight: 700,
                                padding: '1.5px 5px',
                                borderRadius: 999,
                                background: 'var(--hig-tint-soft)',
                                color: 'var(--hig-tint)',
                                border: '1px solid var(--hig-tint-border)',
                              }}
                            >
                              Official Drop
                            </span>
                          )}
                          {c.blindReveal?.enabled && (
                            <span
                              style={{
                                fontSize: 8.5,
                                fontWeight: 700,
                                padding: '1.5px 5px',
                                borderRadius: 999,
                                background: c.blindReveal.revealed
                                  ? 'var(--hig-green-soft)'
                                  : 'rgba(139, 92, 246, 0.18)',
                                color: c.blindReveal.revealed ? '#6ee7b7' : '#ddd6fe',
                                border: c.blindReveal.revealed
                                  ? '1px solid var(--hig-green-border)'
                                  : '1px solid rgba(167, 139, 250, 0.4)',
                              }}
                            >
                              {c.blindReveal.revealed ? '✨ Revealed' : '🔮 Unrevealed'}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 9.5, color: 'rgba(255,255,255,0.6)' }}>
                          Minted: {c.minted_count}
                          {c.max_supply > 0 ? ` / ${c.max_supply}` : ' · Open'} · Mint:{' '}
                          {c.mintPriceSui > 0 ? `${c.mintPriceSui} SUI` : 'Free'} · Proceeds:{' '}
                          <strong style={{ color: 'var(--hig-green)' }}>{c.royaltyBalanceSui ?? 0} SUI</strong>
                          {Array.isArray(c.mintPolicy?.requirements) && c.mintPolicy.requirements.length > 0 && (
                            <> · {c.mintPolicy.requirements.join(' · ')}</>
                          )}
                          {c.website && (
                            <>
                              {' · '}
                              <a
                                href={c.website}
                                target="_blank"
                                rel="noreferrer"
                                style={{ color: '#ffa88c', textDecoration: 'underline' }}
                              >
                                🔗 {formatProjectUrlHost(c.website) || 'Website'} ↗
                              </a>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => {
                          if (editingCollLinkId === c.collection_id) {
                            setEditingCollLinkId(null);
                          } else {
                            setEditingCollLinkId(c.collection_id);
                            setEditingCollLinkUrl(c.website || '');
                          }
                        }}
                        style={smallBtnStyle('rgba(255,255,255,0.06)', 'rgba(255,255,255,0.16)', '#e2e8f0')}
                      >
                        🔗 {editingCollLinkId === c.collection_id ? 'Close Link' : 'Set Link'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (editingCollPolicyId === c.collection_id) {
                            setEditingCollPolicyId(null);
                          } else {
                            const curMode: MintAccessMode = (c.mintAccess || c.mintPolicy?.accessMode || (c.mint_paused ? 'private' : 'community')) as MintAccessMode;
                            setEditingCollPolicyId(c.collection_id);
                            setEditPolicyAccess(curMode);
                            setEditPolicyAllowlist('');
                            setEditPolicyInviteCode('');
                            setEditPolicyReqCollection(c.mintPolicy?.requiredCollectionRef || c.mintPolicy?.requiredCollectionName || '');
                            setEditPolicyMinSui(c.mintPolicy?.minSuiBalance ? String(c.mintPolicy.minSuiBalance) : '');
                            setEditPolicyMaxWallet(c.mintPolicy?.maxPerWallet ? String(c.mintPolicy.maxPerWallet) : '');
                            setEditPolicyRequireSuiNs(Boolean(c.mintPolicy?.requireSuiNsHandle));
                            setEditPolicySummary(c.mintPolicy?.policySummary || '');
                          }
                        }}
                        style={smallBtnStyle('rgba(139,92,246,0.18)', 'rgba(167,139,250,0.42)', '#ddd6fe')}
                      >
                        🛡️ {editingCollPolicyId === c.collection_id ? 'Close Policy' : 'Access / Policy'}
                      </button>
                      {(c.mintAccess || c.mintPolicy?.accessMode || (c.mint_paused ? 'private' : 'community')) !== 'private' && (
                        <button
                          type="button"
                          onClick={() => {
                            const isCurrentlyPaused = Boolean(c.mintPolicy?.paused ?? c.mint_paused);
                            dispatchToAgent(
                              `Update my NFT collection "${c.name}" (${c.collection_id}) to ${
                                isCurrentlyPaused ? 'resume minting (mintPaused=false)' : 'pause minting (mintPaused=true)'
                              }`
                            );
                          }}
                          style={smallBtnStyle(
                            (c.mintPolicy?.paused ?? c.mint_paused) ? 'var(--hig-green-soft)' : 'rgba(245,158,11,0.14)',
                            (c.mintPolicy?.paused ?? c.mint_paused) ? 'rgba(16,185,129,0.4)' : 'rgba(245,158,11,0.38)',
                            (c.mintPolicy?.paused ?? c.mint_paused) ? '#6ee7b7' : '#fcd34d'
                          )}
                        >
                          {(c.mintPolicy?.paused ?? c.mint_paused) ? '▶ Resume Mint' : '⏸ Pause Mint'}
                        </button>
                      )}
                      {c.blindReveal?.enabled && !c.blindReveal.revealed && (
                        <button
                          type="button"
                          onClick={() =>
                            dispatchToAgent(
                              `Reveal my mystery blind-drop NFT collection "${c.name}" (${c.collection_id}) on Sui using reveal_nft_collection`
                            )
                          }
                          style={smallBtnStyle('rgba(139,92,246,0.24)', 'rgba(167,139,250,0.52)', '#ede9fe')}
                        >
                          ✨ Reveal Collection
                        </button>
                      )}
                      {(c.royaltyBalanceSui ?? 0) > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            dispatchToAgent(
                              `Withdraw creator mint proceeds and royalties from my collection "${c.name}" (${c.collection_id})`
                            )
                          }
                          style={smallBtnStyle('rgba(16,185,129,0.2)', 'rgba(16,185,129,0.48)', '#6ee7b7')}
                        >
                          💰 Withdraw {c.royaltyBalanceSui} SUI
                        </button>
                      )}
                    </div>
                    {editingCollPolicyId === c.collection_id && (
                      <div
                        style={{
                          width: '100%',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 7,
                          paddingTop: 8,
                          borderTop: '1px solid rgba(167,139,250,0.25)',
                        }}
                      >
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          {(
                            [
                              { id: 'community', label: '🌐 Community (Open)' },
                              { id: 'private', label: '🔒 Private (Creator Only)' },
                              { id: 'policy_gated', label: '🛡️ Policy-Gated (Auth)' },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setEditPolicyAccess(opt.id)}
                              style={smallBtnStyle(
                                editPolicyAccess === opt.id ? 'rgba(139,92,246,0.28)' : 'rgba(255,255,255,0.05)',
                                editPolicyAccess === opt.id ? 'rgba(167,139,250,0.58)' : 'rgba(255,255,255,0.12)',
                                editPolicyAccess === opt.id ? '#f5f3ff' : '#cbd5e1'
                              )}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                        {editPolicyAccess === 'policy_gated' && (
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                            <input
                              style={inputStyle}
                              value={editPolicyAllowlist}
                              onChange={(e) => setEditPolicyAllowlist(e.target.value)}
                              placeholder="Allowlist (@alice, bob.iwallet.sui, 0x...)"
                            />
                            <input
                              style={inputStyle}
                              value={editPolicyInviteCode}
                              onChange={(e) => setEditPolicyInviteCode(e.target.value)}
                              placeholder="New Invite / Claim Code (optional)"
                            />
                            <input
                              style={inputStyle}
                              value={editPolicyReqCollection}
                              onChange={(e) => setEditPolicyReqCollection(e.target.value)}
                              placeholder="Required NFT Collection (name, symbol, or 0x ID)"
                            />
                            <input
                              style={inputStyle}
                              value={editPolicyMinSui}
                              onChange={(e) => setEditPolicyMinSui(e.target.value)}
                              placeholder="Min Vault SUI Balance (e.g. 5)"
                            />
                            <input
                              style={inputStyle}
                              value={editPolicyMaxWallet}
                              onChange={(e) => setEditPolicyMaxWallet(e.target.value)}
                              placeholder="Max Mints Per Wallet (e.g. 1)"
                            />
                            <input
                              style={inputStyle}
                              value={editPolicySummary}
                              onChange={(e) => setEditPolicySummary(e.target.value)}
                              placeholder="Policy Note (optional)"
                            />
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: '#ddd6fe', gridColumn: '1 / -1' }}>
                              <input
                                type="checkbox"
                                checked={editPolicyRequireSuiNs}
                                onChange={(e) => setEditPolicyRequireSuiNs(e.target.checked)}
                              />
                              Require verified .iwallet.sui identity handle
                            </label>
                          </div>
                        )}
                        {editPolicyAccess === 'community' && (
                          <input
                            style={inputStyle}
                            value={editPolicyMaxWallet}
                            onChange={(e) => setEditPolicyMaxWallet(e.target.value)}
                            placeholder="Optional Max Mints Per Wallet (0 or blank = unlimited)"
                          />
                        )}
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            onClick={() => setEditingCollPolicyId(null)}
                            style={smallBtnStyle('rgba(255,255,255,0.05)', 'rgba(255,255,255,0.14)', '#cbd5e1')}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const clauses: string[] = [`mintAccess="${editPolicyAccess}"`];
                              if (editPolicyAccess === 'community') {
                                clauses.push('mintPaused=false');
                                if (Number(editPolicyMaxWallet || 0) > 0) {
                                  clauses.push(`maxPerWallet=${Math.floor(Number(editPolicyMaxWallet))}`);
                                }
                              } else if (editPolicyAccess === 'policy_gated') {
                                clauses.push('mintPaused=false');
                                if (editPolicyAllowlist.trim()) clauses.push(`allowlist="${editPolicyAllowlist.trim()}"`);
                                if (editPolicyInviteCode.trim()) clauses.push(`inviteCode="${editPolicyInviteCode.trim()}"`);
                                if (editPolicyReqCollection.trim()) clauses.push(`requiredCollectionRef="${editPolicyReqCollection.trim()}"`);
                                if (Number(editPolicyMinSui || 0) > 0) clauses.push(`minSuiBalance=${Number(editPolicyMinSui)}`);
                                if (Number(editPolicyMaxWallet || 0) > 0) clauses.push(`maxPerWallet=${Math.floor(Number(editPolicyMaxWallet))}`);
                                if (editPolicyRequireSuiNs) clauses.push('requireSuiNsHandle=true');
                                if (editPolicySummary.trim()) clauses.push(`policySummary="${editPolicySummary.trim()}"`);
                              }
                              dispatchToAgent(
                                `Update my NFT collection "${c.name}" (${c.collection_id}) mint policy: ${clauses.join(', ')}`
                              );
                              setEditingCollPolicyId(null);
                            }}
                            style={smallBtnStyle('rgba(16,185,129,0.2)', 'rgba(16,185,129,0.5)', '#6ee7b7')}
                          >
                            ✓ Save Mint Policy (MCP)
                          </button>
                        </div>
                      </div>
                    )}
                    {editingCollLinkId === c.collection_id && (
                      <div
                        style={{
                          width: '100%',
                          display: 'flex',
                          gap: 6,
                          alignItems: 'center',
                          paddingTop: 6,
                          borderTop: '1px solid var(--hig-separator)',
                        }}
                      >
                        <input
                          style={{ ...inputStyle, flex: 1 }}
                          value={editingCollLinkUrl}
                          onChange={(e) => setEditingCollLinkUrl(e.target.value)}
                          placeholder="Company / DAO / Project URL (e.g. https://acme.xyz)"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const normalized = normalizeClientProjectUrl(editingCollLinkUrl);
                            if (!normalized) return;
                            dispatchToAgent(
                              `Update my NFT collection "${c.name}" (${c.collection_id}) website link to projectUrl="${normalized}"`
                            );
                            setEditingCollLinkId(null);
                          }}
                          disabled={!normalizeClientProjectUrl(editingCollLinkUrl)}
                          style={{
                            ...smallBtnStyle('var(--hig-tint)', 'var(--hig-tint)', '#ffffff'),
                            opacity: normalizeClientProjectUrl(editingCollLinkUrl) ? 1 : 0.45,
                            cursor: normalizeClientProjectUrl(editingCollLinkUrl) ? 'pointer' : 'not-allowed',
                          }}
                        >
                          Save Link →
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Owned NFTs List */}
          {Array.isArray(portfolio?.nfts) && portfolio.nfts.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {portfolio.nfts.map((nft: any) => {
                const badge = custodyBadge(nft.custody_state);
                const isExpanded = activeNftId === nft.nft_id;
                const kind = nft.template_kind || 'collectible_pfp';
                const isExternalNft = Boolean(nft.isExternal || kind === 'external' || !nft.collection_id);
                const isSoulbound = kind === 'soulbound_badge';

                return (
                  <div
                    key={nft.nft_id}
                    style={{
                      background: 'var(--hig-surface-secondary)',
                      border: '1px solid var(--hig-separator)',
                      borderRadius: 12,
                      padding: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minWidth: 0 }}>
                        <div
                          style={{
                            width: 58,
                            height: 58,
                            borderRadius: 11,
                            overflow: 'hidden',
                            flexShrink: 0,
                            border: '1px solid var(--hig-tint-border)',
                            background: 'rgba(18, 10, 8, 0.88)',
                            boxShadow: '0 4px 12px var(--hig-surface-secondary)',
                          }}
                        >
                          <img
                            src={
                              nft.image_url && !String(nft.image_url).includes('iwallet.sui/nft/')
                                ? resolveDiceBearDisplayUrl(nft.image_url)
                                : getFallbackNftArtworkUrl(nft.name, kind)
                            }
                            alt={nft.name}
                            onError={(e) => {
                              const target = e.currentTarget;
                              const fallback = getFallbackNftArtworkUrl(nft.name, kind);
                              if (target.src !== fallback) target.src = fallback;
                            }}
                            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                          />
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 12.5, fontWeight: 800, color: '#fff' }}>{nft.name}</span>
                            <span
                              style={{
                                fontSize: 9.5,
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: 999,
                                background: badge.bg,
                                color: badge.color,
                                border: `1px solid ${badge.border}`,
                              }}
                            >
                              {badge.label}
                            </span>
                            <span
                              style={{
                                fontSize: 9.5,
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: 999,
                                background: isExternalNft
                                  ? 'rgba(56, 189, 248, 0.14)'
                                  : 'var(--hig-tint-soft)',
                                color: isExternalNft ? '#7dd3fc' : '#ffb9a1',
                                border: isExternalNft
                                  ? '1px solid rgba(56, 189, 248, 0.36)'
                                  : '1px solid var(--hig-tint-border)',
                              }}
                            >
                              {isExternalNft ? '🌐 External Sui' : templateLabel(kind)}
                            </span>
                          </div>
                          <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.52)', marginTop: 3, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                            <span>
                              ID:{' '}
                              <a
                                href={nft.suiscanUrl || `${getSuiExplorerBaseUrlClient()}/object/${nft.nft_id}`}
                                target="_blank"
                                rel="noreferrer"
                                style={{ color: 'var(--hig-tint)', textDecoration: 'underline' }}
                              >
                                {shortHex(nft.nft_id)} ↗
                              </a>
                            </span>
                            <span>· Edition #{nft.edition} · Tier: {nft.tier}</span>
                            {nft.nft_type ? (
                              <span>
                                · Collection:{' '}
                                <a
                                  href={
                                    nft.collectionSuiscanUrl ||
                                    `${getSuiExplorerBaseUrlClient()}/collection/${encodeURIComponent(String(nft.nft_type))}`
                                  }
                                  target="_blank"
                                  rel="noreferrer"
                                  style={{ color: 'var(--hig-tint)', textDecoration: 'underline' }}
                                >
                                  <code>{String(nft.nft_type).split('::').slice(1).join('::')}</code> ↗
                                </a>
                              </span>
                            ) : null}
                            {nft.website && formatProjectUrlHost(nft.website) ? (
                              <span>
                                ·{' '}
                                <a
                                  href={nft.website}
                                  target="_blank"
                                  rel="noreferrer"
                                  style={{ color: '#ffa88c', textDecoration: 'underline' }}
                                >
                                  🔗 {formatProjectUrlHost(nft.website)} ↗
                                </a>
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                      {nft.listedPriceSui ? (
                        <div style={{ textAlign: 'right', fontSize: 11.5, fontWeight: 800, color: 'var(--hig-green)' }}>
                          {nft.listedPriceSui} SUI
                        </div>
                      ) : null}
                    </div>

                    {/* Traits & Custom State pills */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {Object.entries(nft.custom_state_json || {})
                        .filter(
                          ([k]) =>
                            ![
                              'isExternal',
                              'collectionTitle',
                              'collectionSlug',
                              'purchasedFromKioskId',
                              'source',
                              'blindUnrevealed',
                              'revealedAtMs',
                              'pendingOnChainRevealSync',
                              'mintPhaseId',
                            ].includes(k)
                        )
                        .map(([k, v]) => (
                        <span
                          key={`cs-${k}`}
                          style={{
                            fontSize: 9.5,
                            background: 'var(--hig-tint-soft)',
                            border: '1px solid var(--hig-tint-border)',
                            color: 'var(--hig-tint)',
                            borderRadius: 6,
                            padding: '2px 6px',
                          }}
                        >
                          {k}: {String(v)}
                        </span>
                      ))}
                      {Object.entries(nft.attributes_json || {}).map(([k, v]) => (
                        <span
                          key={`at-${k}`}
                          style={{
                            fontSize: 9.5,
                            background: 'var(--hig-surface-secondary)',
                            border: '1px solid var(--hig-separator)',
                            color: 'var(--hig-label-secondary)',
                            borderRadius: 6,
                            padding: '2px 6px',
                          }}
                        >
                          {k}: {String(v)}
                        </span>
                      ))}
                    </div>

                    {/* Action Row -> Dispatches strictly to Agent MCP tools */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {!isSoulbound && nft.custody_state !== 'KIOSK_LOCKED' && nft.custody_state !== 'LISTED' && (
                        <button
                          type="button"
                          onClick={() => dispatchToAgent(`Lock my NFT "${nft.name}" (${nft.nft_id}) inside my personal Sui Kiosk`)}
                          style={smallBtnStyle('var(--hig-tint-soft)', 'var(--hig-tint-border)', '#fff1ec')}
                        >
                          🔒 Lock in Kiosk
                        </button>
                      )}
                      {!isSoulbound && nft.custody_state === 'WALLET' && (
                        <button
                          type="button"
                          onClick={() => dispatchToAgent(`Place my NFT "${nft.name}" (${nft.nft_id}) in my personal Sui Kiosk`)}
                          style={smallBtnStyle('rgba(255, 92, 43, 0.16)', 'rgba(255, 92, 43, 0.4)', '#ffddd1')}
                        >
                          📦 Place
                        </button>
                      )}
                      {!isSoulbound && nft.custody_state === 'KIOSK_PLACED' && (
                        <button
                          type="button"
                          onClick={() => dispatchToAgent(`Take my unlocked NFT "${nft.name}" (${nft.nft_id}) out of my Sui Kiosk`)}
                          style={smallBtnStyle('rgba(148,163,184,0.14)', 'rgba(148,163,184,0.32)', '#e2e8f0')}
                        >
                          ↩ Take
                        </button>
                      )}
                      {!isSoulbound && nft.custody_state !== 'LISTED' && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveNftId(nft.nft_id);
                            setActiveAction(isExpanded && activeAction === 'list' ? null : 'list');
                          }}
                          style={smallBtnStyle('var(--hig-green-soft)', 'rgba(16,185,129,0.42)', '#6ee7b7')}
                        >
                          🏷️ List
                        </button>
                      )}
                      {nft.custody_state === 'LISTED' && (
                        <button
                          type="button"
                          onClick={() => dispatchToAgent(`Delist my NFT "${nft.name}" (${nft.nft_id}) from my Sui Kiosk`)}
                          style={smallBtnStyle('var(--hig-tint-soft)', 'var(--hig-tint-border)', '#ffb9a1')}
                        >
                          ✕ Delist
                        </button>
                      )}
                      {!isExternalNft && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveNftId(nft.nft_id);
                              setActiveAction(isExpanded && activeAction === 'manipulate' ? null : 'manipulate');
                              setEditTier(nft.tier || '');
                            }}
                            style={smallBtnStyle('var(--hig-tint-soft)', 'var(--hig-tint-border)', '#ffddd1')}
                          >
                            ✨ Manipulate
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveNftId(nft.nft_id);
                              setActiveAction(isExpanded && activeAction === 'domain' ? null : 'domain');
                              setDomainParam('');
                            }}
                            style={smallBtnStyle('rgba(220, 44, 0, 0.18)', 'var(--hig-tint-border)', '#ffb9a1')}
                          >
                            ⚡ Contract Action
                          </button>
                        </>
                      )}
                      {!isSoulbound && nft.custody_state !== 'KIOSK_LOCKED' && nft.custody_state !== 'LISTED' && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveNftId(nft.nft_id);
                            setActiveAction(isExpanded && activeAction === 'transfer' ? null : 'transfer');
                          }}
                          style={smallBtnStyle('rgba(255,255,255,0.06)', 'rgba(255,255,255,0.16)', '#e2e8f0')}
                        >
                          ↗ Transfer
                        </button>
                      )}
                      {!isExternalNft && nft.custody_state !== 'KIOSK_LOCKED' && nft.custody_state !== 'LISTED' && (
                        <button
                          type="button"
                          onClick={() => dispatchToAgent(`Burn my unlocked NFT "${nft.name}" (${nft.nft_id}) permanently`)}
                          style={smallBtnStyle('rgba(239,68,68,0.14)', 'rgba(239,68,68,0.38)', '#fca5a5')}
                        >
                          🔥 Burn
                        </button>
                      )}
                    </div>

                    {/* Inline Action Prompt Composer */}
                    {isExpanded && activeAction === 'list' && (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 6, borderTop: '1px solid var(--hig-separator)' }}>
                        <input
                          style={{ ...inputStyle, width: 100 }}
                          value={listPriceSui}
                          onChange={(e) => setListPriceSui(e.target.value)}
                          placeholder="Price SUI"
                        />
                        <input
                          style={{ ...inputStyle, flex: 1, minWidth: 140 }}
                          value={listExclusiveBuyer}
                          onChange={(e) => setListExclusiveBuyer(e.target.value)}
                          placeholder="Optional exclusive buyer (@user / .iwallet.sui)"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            dispatchToAgent(
                              `List my NFT "${nft.name}" (${nft.nft_id}) in my Sui Kiosk for ${listPriceSui} SUI${
                                listExclusiveBuyer.trim() ? ` exclusively reserved for ${listExclusiveBuyer.trim()}` : ''
                              }`
                            )
                          }
                          style={smallBtnStyle('var(--hig-green-soft)', 'rgba(16,185,129,0.5)', '#6ee7b7')}
                        >
                          Send to Agent →
                        </button>
                      </div>
                    )}

                    {isExpanded && activeAction === 'manipulate' && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, paddingTop: 6, borderTop: '1px solid var(--hig-separator)' }}>
                        <input style={inputStyle} value={editTier} onChange={(e) => setEditTier(e.target.value)} placeholder="New Tier (e.g. Mythic)" />
                        <input style={inputStyle} value={editTraits} onChange={(e) => setEditTraits(e.target.value)} placeholder="Traits (power=150, aura=Gold)" />
                        <input style={inputStyle} value={accSlot} onChange={(e) => setAccSlot(e.target.value)} placeholder="Attach Slot (e.g. weapon)" />
                        <input style={inputStyle} value={accName} onChange={(e) => setAccName(e.target.value)} placeholder="Accessory Name (e.g. Plasma Blade)" />
                        <button
                          type="button"
                          style={{ ...smallBtnStyle('var(--hig-tint-soft)', 'var(--hig-tint-border)', '#fff1ec'), gridColumn: '1 / -1' }}
                          onClick={() =>
                            dispatchToAgent(
                              `Manipulate my NFT "${nft.name}" (${nft.nft_id}):${editTier ? ` set tier="${editTier}"` : ''}${
                                editTraits ? ` set traits ${editTraits}` : ''
                              }${accSlot && accName ? ` attach accessory "${accName}" to slot "${accSlot}"` : ''}`
                            )
                          }
                        >
                          Manipulate via Agent (MCP) →
                        </button>
                      </div>
                    )}

                    {isExpanded && activeAction === 'domain' && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingTop: 6, borderTop: '1px solid var(--hig-separator)' }}>
                        {kind === 'event_ticket' && (
                          <>
                            <button type="button" style={smallBtnStyle('rgba(16,185,129,0.2)', 'rgba(16,185,129,0.45)', '#6ee7b7')} onClick={() => dispatchToAgent(`Execute check_in_ticket on my ticket "${nft.name}" (${nft.nft_id})`)}>✅ Check In Ticket</button>
                            <button type="button" style={smallBtnStyle('var(--hig-tint-soft)', 'var(--hig-tint-border)', '#fff1ec')} onClick={() => dispatchToAgent(`Execute redeem_ticket on my ticket "${nft.name}" (${nft.nft_id})`)}>🎟️ Redeem Ticket</button>
                          </>
                        )}
                        {kind === 'membership_pass' && (
                          <>
                            <button type="button" style={smallBtnStyle('rgba(16,185,129,0.2)', 'rgba(16,185,129,0.45)', '#6ee7b7')} onClick={() => dispatchToAgent(`Execute renew_pass on "${nft.name}" (${nft.nft_id}) for 30 more days`)}>🔄 Renew Pass (+30d)</button>
                            <button type="button" style={smallBtnStyle('var(--hig-tint-soft)', 'var(--hig-tint-border)', '#ffddd1')} onClick={() => dispatchToAgent(`Execute award_points (+100 points) on "${nft.name}" (${nft.nft_id})`)}>⭐ Award +100 Pts</button>
                          </>
                        )}
                        {kind === 'gaming_asset' && (
                          <>
                            <button type="button" style={smallBtnStyle('rgba(16,185,129,0.2)', 'rgba(16,185,129,0.45)', '#6ee7b7')} onClick={() => dispatchToAgent(`Execute level_up (+1 level, +20 power) on "${nft.name}" (${nft.nft_id})`)}>⬆️ Level Up</button>
                            <button type="button" style={smallBtnStyle('var(--hig-tint-soft)', 'var(--hig-tint-border)', '#ffddd1')} onClick={() => dispatchToAgent(`Execute grant_xp (+250 XP) on "${nft.name}" (${nft.nft_id})`)}>✨ Grant +250 XP</button>
                          </>
                        )}
                        {kind === 'soulbound_badge' && (
                          <button type="button" style={smallBtnStyle('rgba(239,68,68,0.2)', 'rgba(239,68,68,0.45)', '#fca5a5')} onClick={() => dispatchToAgent(`Execute revoke_credential on "${nft.name}" (${nft.nft_id}) with reason "${domainParam || 'Revoked by issuer'}"`)}>🚫 Revoke Credential</button>
                        )}
                        <input
                          style={{ ...inputStyle, flex: 1, minWidth: 150 }}
                          value={domainParam}
                          onChange={(e) => setDomainParam(e.target.value)}
                          placeholder="Event payload or custom field (key=value)"
                        />
                        <button
                          type="button"
                          style={smallBtnStyle('var(--hig-tint-soft)', 'var(--hig-tint-border)', '#fff1ec')}
                          onClick={() =>
                            dispatchToAgent(
                              `Execute emit_custom_event on "${nft.name}" (${nft.nft_id}) with eventKind="CUSTOM_EVENT" and payload="${domainParam || 'verified'}"`
                            )
                          }
                        >
                          Emit Event →
                        </button>
                      </div>
                    )}

                    {isExpanded && activeAction === 'transfer' && (
                      <div style={{ display: 'flex', gap: 6, paddingTop: 6, borderTop: '1px solid var(--hig-separator)' }}>
                        <input
                          style={{ ...inputStyle, flex: 1 }}
                          value={transferTo}
                          onChange={(e) => setTransferTo(e.target.value)}
                          placeholder="Recipient @username, .iwallet.sui, or 0x..."
                        />
                        <button
                          type="button"
                          onClick={() => dispatchToAgent(`Transfer my NFT "${nft.name}" (${nft.nft_id}) to ${transferTo.trim()}`)}
                          style={smallBtnStyle('var(--hig-tint-soft)', 'var(--hig-tint-border)', '#fff1ec')}
                        >
                          Send via Agent →
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ textAlign: 'center', padding: 24, fontSize: 11.5, color: 'rgba(255,255,255,0.55)' }}>
              No NFTs in your Kiosk yet. Open <strong>Contract Studio</strong> or tell the voice agent: &ldquo;Launch an event ticket contract for Lagos Tech Fest and mint 2 VIP tickets locked in my Kiosk.&rdquo;
            </div>
          )}
        </div>
      )}

      {/* TAB 2: COMMUNITY LAUNCHPAD & SECONDARY MARKETPLACE */}
      {subTab === 'marketplace' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, overflowY: 'auto' }}>
          <input
            style={inputStyle}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search launched collections (by name, symbol, creator @handle) or Kiosk listings…"
          />

          {/* SECTION 1: COMMUNITY LAUNCHPAD — MINT & CUSTOMIZE FROM ANY USER'S COLLECTION */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 800, color: '#f3e8ff' }}>
                  🚀 Community NFT Launchpad ({marketplace?.collections?.length ?? 0})
                </div>
                <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.58)' }}>
                  Mint from collections launched by any iWallet user and customize name, traits, tier &amp; artwork to your taste.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSubTab('launch')}
                style={smallBtnStyle('var(--hig-tint-soft)', 'var(--hig-tint-border)', '#fff1ec')}
              >
                + Launch Your Collection
              </button>
            </div>

            {Array.isArray(marketplace?.collections) && marketplace.collections.length > 0 ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: 10 }}>
                {marketplace.collections.map((c: any) => {
                  const isMine =
                    Boolean(portfolio?.identityId) &&
                    String(c.creator_identity_id || '').toLowerCase() ===
                      String(portfolio.identityId).toLowerCase();
                  const isCustomizerOpen = launchpadMintCollId === c.collection_id;
                  const mintAccess: MintAccessMode = (c.mintAccess || c.mintPolicy?.accessMode || (c.mint_paused ? 'private' : 'community')) as MintAccessMode;
                  const eligibility = c.viewerEligibility;
                  const policyReqs: string[] = Array.isArray(c.mintPolicy?.requirements)
                    ? c.mintPolicy.requirements
                    : [];
                  const requiresCodeForViewer = Boolean(!isMine && c.mintPolicy?.requiresInviteCode);
                  const canMint =
                    !c.soldOut &&
                    (isMine ||
                      Boolean(c.publicMintOpen) ||
                      (Boolean(c.policyGatedOpen) &&
                        (!eligibility || eligibility.canMintNow || eligibility.canMintWithCode)));
                  const badge = mintAccessBadgeInfo(c);
                  const qtyNum = Math.max(1, Math.min(10, Number(launchpadMintQty || 1)));
                  const totalCostSui = isMine ? 0 : Number(((c.mintPriceSui || 0) * qtyNum).toFixed(6));

                  return (
                    <div
                      key={c.collection_id}
                      style={{
                        background: 'var(--hig-surface-secondary)',
                        border: isCustomizerOpen
                          ? '1px solid var(--hig-tint-border)'
                          : '1px solid var(--hig-separator)',
                        borderRadius: 12,
                        padding: 11,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        gridColumn: isCustomizerOpen ? '1 / -1' : undefined,
                      }}
                    >
                      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                        <div
                          style={{
                            position: 'relative',
                            width: 68,
                            height: 68,
                            borderRadius: 11,
                            overflow: 'hidden',
                            flexShrink: 0,
                            border: '1px solid var(--hig-tint-border)',
                            background: 'rgba(18, 10, 8, 0.88)',
                          }}
                        >
                          <img
                            src={
                              c.image_url && !String(c.image_url).includes('iwallet.sui/nft/')
                                ? resolveDiceBearDisplayUrl(c.image_url)
                                : getFallbackNftArtworkUrl(c.name, c.templateKind || c.template_kind)
                            }
                            alt={c.name}
                            onError={(e) => {
                              const target = e.currentTarget;
                              const fallback = getFallbackNftArtworkUrl(c.name, c.templateKind || c.template_kind);
                              if (target.src !== fallback) target.src = fallback;
                            }}
                            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                          />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 12.5, fontWeight: 800, color: '#fff' }}>{c.name}</span>
                            <span style={{ fontSize: 10, color: 'var(--hig-label-tertiary)', fontWeight: 700 }}>${c.symbol}</span>
                            <span
                              style={{
                                fontSize: 9,
                                fontWeight: 700,
                                padding: '2px 6px',
                                borderRadius: 999,
                                background: badge.bg,
                                color: badge.color,
                                border: `1px solid ${badge.border}`,
                              }}
                            >
                              {badge.label}
                            </span>
                            {c.activePhase?.name && (
                              <span
                                style={{
                                  fontSize: 9,
                                  fontWeight: 700,
                                  padding: '2px 6px',
                                  borderRadius: 999,
                                  background: 'var(--hig-green-soft)',
                                  color: 'var(--hig-green)',
                                  border: '1px solid var(--hig-green-border)',
                                }}
                              >
                                ⚡ {c.activePhase.name}
                              </span>
                            )}
                            {c.metadataMode === 'official_locked' && (
                              <span
                                style={{
                                  fontSize: 9,
                                  fontWeight: 700,
                                  padding: '2px 6px',
                                  borderRadius: 999,
                                  background: 'var(--hig-tint-soft)',
                                  color: 'var(--hig-tint)',
                                  border: '1px solid var(--hig-tint-border)',
                                }}
                              >
                                Official Drop
                              </span>
                            )}
                            {c.blindReveal?.enabled && !c.blindReveal.revealed && (
                              <span
                                style={{
                                  fontSize: 9,
                                  fontWeight: 700,
                                  padding: '2px 6px',
                                  borderRadius: 999,
                                  background: 'rgba(139, 92, 246, 0.16)',
                                  color: '#ddd6fe',
                                  border: '1px solid rgba(167, 139, 250, 0.4)',
                                }}
                              >
                                🔮 Mystery Reveal
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.6)', marginTop: 2, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <span>{templateLabel(c.templateKind || c.template_kind)}</span>
                            <span>
                              · by{' '}
                              <strong style={{ color: isMine ? 'var(--hig-tint)' : '#ffb9a1' }}>
                                {isMine ? 'You' : c.creatorHandle || shortHex(c.creator_identity_id)}
                              </strong>
                            </span>
                            {c.collectionSuiscanUrl && (
                              <a
                                href={c.collectionSuiscanUrl}
                                target="_blank"
                                rel="noreferrer"
                                style={{ color: 'var(--hig-tint)', textDecoration: 'underline' }}
                              >
                                Suiscan ↗
                              </a>
                            )}
                            {c.website && formatProjectUrlHost(c.website) && (
                              <a
                                href={c.website}
                                target="_blank"
                                rel="noreferrer"
                                style={{ color: '#ffa88c', textDecoration: 'underline' }}
                              >
                                🔗 {formatProjectUrlHost(c.website)} ↗
                              </a>
                            )}
                          </div>
                          {c.description && (
                            <div
                              style={{
                                fontSize: 10,
                                color: 'rgba(255,255,255,0.55)',
                                marginTop: 3,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                display: '-webkit-box',
                                WebkitLineClamp: 2,
                                WebkitBoxOrient: 'vertical',
                              }}
                            >
                              {c.description}
                            </div>
                          )}
                        </div>
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                          flexWrap: 'wrap',
                          fontSize: 10.5,
                          color: 'var(--hig-label-secondary)',
                          padding: '6px 8px',
                          borderRadius: 8,
                          background: 'rgba(5,7,12,0.55)',
                        }}
                      >
                        <span>
                          Mint:{' '}
                          <strong style={{ color: 'var(--hig-green)' }}>
                            {isMine
                              ? 'Free (Creator)'
                              : c.mintPriceSui > 0
                                ? `${c.mintPriceSui} SUI`
                                : 'Free'}
                          </strong>
                        </span>
                        <span>
                          Supply:{' '}
                          <strong>
                            {c.minted_count}
                            {c.max_supply > 0 ? ` / ${c.max_supply}` : ' (Open)'}
                          </strong>
                        </span>
                        <span>Royalty: {c.royaltyPct}%</span>
                        {c.floorPriceSui !== null && c.floorPriceSui !== undefined && (
                          <span>
                            Floor: <strong style={{ color: 'var(--hig-label)' }}>{c.floorPriceSui} SUI</strong>
                          </span>
                        )}
                        {Number(c.totalVolumeSui || 0) > 0 && (
                          <span>
                            Vol: <strong style={{ color: 'var(--hig-tint)' }}>{c.totalVolumeSui} SUI</strong>
                          </span>
                        )}
                        {Number(c.uniqueHolders || 0) > 0 && (
                          <span>Holders: {c.uniqueHolders}</span>
                        )}
                      </div>

                      {c.max_supply > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <div
                            style={{
                              width: '100%',
                              height: 5,
                              borderRadius: 999,
                              background: 'var(--hig-fill-tertiary)',
                              overflow: 'hidden',
                            }}
                          >
                            <div
                              style={{
                                width: `${Math.max(2, Math.min(100, Number(c.mintProgressPct ?? (c.minted_count / c.max_supply) * 100)))}%`,
                                height: '100%',
                                borderRadius: 999,
                                background: c.soldOut
                                  ? '#737373'
                                  : 'var(--hig-tint)',
                              }}
                            />
                          </div>
                        </div>
                      )}

                      {(mintAccess === 'policy_gated' || policyReqs.length > 0) && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            {policyReqs.map((req, rIdx) => (
                              <span
                                key={rIdx}
                                style={{
                                  fontSize: 9,
                                  fontWeight: 600,
                                  padding: '2px 6px',
                                  borderRadius: 6,
                                  background: 'rgba(139,92,246,0.12)',
                                  border: '1px solid rgba(167,139,250,0.3)',
                                  color: '#ddd6fe',
                                }}
                              >
                                {req}
                              </span>
                            ))}
                          </div>
                          {c.mintPolicy?.policySummary && (
                            <div style={{ fontSize: 9.5, color: 'rgba(221,214,254,0.85)' }}>
                              {c.mintPolicy.policySummary}
                            </div>
                          )}
                          {!isMine && eligibility && !eligibility.canMintNow && !eligibility.canMintWithCode && eligibility.reasons?.length > 0 && (
                            <div style={{ fontSize: 9.5, color: 'var(--hig-red)' }}>
                              🔒 {eligibility.reasons[0]}
                            </div>
                          )}
                        </div>
                      )}

                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'space-between' }}>
                        <button
                          type="button"
                          onClick={() => {
                            if (!isCustomizerOpen) {
                              setLaunchpadMintCollId(c.collection_id);
                              setLaunchpadMintName(`${c.name} #${Number(c.minted_count || 0) + 1}`);
                              setLaunchpadMintDesc(c.description || `${c.name} collectible`);
                              setLaunchpadMintProjectUrl(c.website || '');
                              setLaunchpadMintTier('Standard');
                              setLaunchpadMintTraits('');
                              setLaunchpadMintQty('1');
                              setLaunchpadMintLock(c.lock_in_kiosk_default !== false);
                              setLaunchpadCustomArtMode('collection');
                              setLaunchpadArtworkSelection(null);
                              setLaunchpadCollectionUnitPicks([]);
                            }
                            setLaunchpadDeckCollection(c);
                          }}
                          style={{
                            ...smallBtnStyle(
                              'var(--hig-tint-soft)',
                              'var(--hig-tint-border)',
                              '#ffddd1'
                            ),
                            whiteSpace: 'nowrap',
                          }}
                        >
                          👁 View Avatars
                        </button>
                        <button
                          type="button"
                          disabled={!canMint}
                          onClick={() => {
                            if (isCustomizerOpen) {
                              setLaunchpadMintCollId(null);
                              setLaunchpadCollectionUnitPicks([]);
                              return;
                            }
                            setLaunchpadMintCollId(c.collection_id);
                            setLaunchpadMintName(`${c.name} #${Number(c.minted_count || 0) + 1}`);
                            setLaunchpadMintDesc(c.description || `${c.name} collectible`);
                            setLaunchpadMintProjectUrl(c.website || '');
                            setLaunchpadMintTier('Standard');
                            setLaunchpadMintTraits('');
                            setLaunchpadMintQty('1');
                            setLaunchpadMintLock(c.lock_in_kiosk_default !== false);
                            setLaunchpadMintInviteCode('');
                            setLaunchpadCustomArtMode('collection');
                            setLaunchpadArtworkSelection(null);
                            setLaunchpadCollectionUnitPicks([]);
                          }}
                          style={{
                            ...smallBtnStyle(
                              canMint ? 'var(--hig-tint-soft)' : 'rgba(255,255,255,0.04)',
                              canMint ? 'var(--hig-tint-border)' : 'rgba(255,255,255,0.1)',
                              canMint ? '#fff1ec' : '#64748b'
                            ),
                            opacity: canMint ? 1 : 0.6,
                            cursor: canMint ? 'pointer' : 'not-allowed',
                            flex: 1,
                          }}
                        >
                          {isCustomizerOpen
                            ? '▲ Close Customizer'
                            : c.soldOut
                              ? 'Sold Out'
                              : !canMint
                                ? mintAccess === 'private'
                                  ? '🔒 Creator Only'
                                  : mintAccess === 'policy_gated'
                                    ? '🛡️ Policy Not Met'
                                    : 'Mint Paused'
                                : isMine
                                  ? '✨ Mint (Creator)'
                                  : mintAccess === 'policy_gated'
                                    ? requiresCodeForViewer
                                      ? '🔑 Enter Code & Mint'
                                      : '🛡️ Verify & Mint'
                                    : '✨ Customize & Mint'}
                        </button>
                      </div>

                      {/* Inline Per-Collection Customizer */}
                      {isCustomizerOpen && (
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                            paddingTop: 8,
                            borderTop: '1px solid var(--hig-tint-border)',
                          }}
                        >
                          <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--hig-tint)' }}>
                            Customize your NFT from &ldquo;{c.name}&rdquo;
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 7 }}>
                            <input
                              style={inputStyle}
                              value={launchpadMintName}
                              onChange={(e) => setLaunchpadMintName(e.target.value)}
                              placeholder="Custom NFT Name"
                            />
                            <input
                              style={inputStyle}
                              value={launchpadMintTier}
                              onChange={(e) => setLaunchpadMintTier(e.target.value)}
                              placeholder="Tier / Rarity (e.g. Rare, VIP)"
                            />
                            <input
                              style={inputStyle}
                              value={launchpadMintTraits}
                              onChange={(e) => setLaunchpadMintTraits(e.target.value)}
                              placeholder="Custom Traits (e.g. vibe=Cyber, power=99)"
                            />
                            <input
                              style={inputStyle}
                              value={launchpadMintQty}
                              onChange={(e) => setLaunchpadMintQty(e.target.value)}
                              placeholder="Quantity (1-10)"
                            />
                          </div>
                          <input
                            style={inputStyle}
                            value={launchpadMintDesc}
                            onChange={(e) => setLaunchpadMintDesc(e.target.value)}
                            placeholder="Custom NFT Description"
                          />
                          <input
                            style={inputStyle}
                            value={launchpadMintProjectUrl}
                            onChange={(e) => setLaunchpadMintProjectUrl(e.target.value)}
                            placeholder="Project / Organization Website URL (optional — e.g. https://yourproject.xyz)"
                          />
                          {requiresCodeForViewer && (
                            <input
                              style={{
                                ...inputStyle,
                                borderColor: 'rgba(167,139,250,0.5)',
                              }}
                              value={launchpadMintInviteCode}
                              onChange={(e) => setLaunchpadMintInviteCode(e.target.value)}
                              placeholder="🔑 Required Authorization Invite / Claim Code"
                            />
                          )}

                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--hig-label-secondary)' }}>Artwork:</span>
                            <button
                              type="button"
                              onClick={() => {
                                setLaunchpadCustomArtMode('collection');
                                setLaunchpadArtworkSelection(null);
                              }}
                              style={smallBtnStyle(
                                launchpadCustomArtMode === 'collection' ? 'var(--hig-tint-soft)' : 'rgba(255,255,255,0.05)',
                                launchpadCustomArtMode === 'collection' ? 'var(--hig-tint-border)' : 'rgba(255,255,255,0.12)',
                                launchpadCustomArtMode === 'collection' ? '#fff1ec' : '#cbd5e1'
                              )}
                            >
                              Use Collection Style
                            </button>
                            {launchpadCustomArtMode === 'collection' && (
                              <button
                                type="button"
                                onClick={() => setLaunchpadDeckCollection(c)}
                                style={smallBtnStyle(
                                  launchpadCollectionUnitPicks.filter(Boolean).length > 0
                                    ? 'var(--hig-green-soft)'
                                    : 'var(--hig-tint-soft)',
                                  launchpadCollectionUnitPicks.filter(Boolean).length > 0
                                    ? 'rgba(52,211,153,0.55)'
                                    : 'var(--hig-tint-border)',
                                  launchpadCollectionUnitPicks.filter(Boolean).length > 0
                                    ? '#a7f3d0'
                                    : '#ffddd1'
                                )}
                              >
                                👁{' '}
                                {launchpadCollectionUnitPicks.slice(0, qtyNum).filter(Boolean).length > 0
                                  ? `Picked ${launchpadCollectionUnitPicks.slice(0, qtyNum).filter(Boolean).length}/${qtyNum} Unit Avatars (Edit)`
                                  : `Pick Specific Avatars (${qtyNum} Unit${qtyNum > 1 ? 's' : ''})`}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setLaunchpadCustomArtMode('custom')}
                              style={smallBtnStyle(
                                launchpadCustomArtMode === 'custom' ? 'var(--hig-tint-soft)' : 'rgba(255,255,255,0.05)',
                                launchpadCustomArtMode === 'custom' ? 'var(--hig-tint-border)' : 'rgba(255,255,255,0.12)',
                                launchpadCustomArtMode === 'custom' ? '#fff1ec' : '#cbd5e1'
                              )}
                            >
                              ✦ Customize My Artwork / Upload
                            </button>
                          </div>

                          {launchpadCustomArtMode === 'custom' && (
                            <NftArtStudioCard
                              variant="embedded"
                              templateKind={(c.templateKind || c.template_kind || 'collectible_pfp') as TemplateKind}
                              collectionName={launchpadMintName || c.name}
                              mintQuantity={qtyNum}
                              onMintQuantityChange={(q) => setLaunchpadMintQty(String(q))}
                              headerContextLabel={`Minting ${qtyNum}x from ${c.name}`}
                              onSelectionChange={setLaunchpadArtworkSelection}
                            />
                          )}

                          {c.transferable !== false && (
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, color: 'var(--hig-label-secondary)' }}>
                              <input
                                type="checkbox"
                                checked={launchpadMintLock}
                                onChange={(e) => setLaunchpadMintLock(e.target.checked)}
                              />
                              Lock minted NFT directly in my Sui Kiosk
                            </label>
                          )}

                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              flexWrap: 'wrap',
                              paddingTop: 4,
                            }}
                          >
                            <span style={{ fontSize: 10.5, color: 'var(--hig-label-tertiary)' }}>
                              Total mint payment:{' '}
                              <strong style={{ color: 'var(--hig-green)' }}>
                                {totalCostSui > 0 ? `${totalCostSui} SUI (from your iWallet)` : 'Free'}
                              </strong>
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                const collPicks = launchpadCollectionUnitPicks
                                  .slice(0, qtyNum)
                                  .filter((v): v is string => Boolean(v && v.trim()));
                                const collArtSpec = c.artworkSpec || {};
                                const collPickClause =
                                  collPicks.length > 0
                                    ? collArtSpec.source === 'uploaded' ||
                                      collPicks.every((u) => /^https?:\/\//i.test(u))
                                      ? `customImageUrls=${JSON.stringify(collPicks)}`
                                      : `dicebearEditionSeeds=${JSON.stringify(collPicks)}`
                                    : '';
                                const artClause =
                                  launchpadCustomArtMode === 'custom'
                                    ? buildArtworkSpecClause(launchpadArtworkSelection)
                                    : collPickClause;
                                const descClause = launchpadMintDesc.trim()
                                  ? `, description="${launchpadMintDesc.trim()}"`
                                  : '';
                                const cleanLaunchpadUrl = normalizeClientProjectUrl(launchpadMintProjectUrl);
                                const urlClause = cleanLaunchpadUrl
                                  ? `, projectUrl="${cleanLaunchpadUrl}"`
                                  : '';
                                const traitClause = launchpadMintTraits.trim()
                                  ? `, traits (${launchpadMintTraits.trim()})`
                                  : '';
                                const inviteClause = launchpadMintInviteCode.trim()
                                  ? `, inviteCode="${launchpadMintInviteCode.trim()}"`
                                  : '';
                                const custodyClause =
                                  c.transferable === false
                                    ? 'as a soulbound NFT to my wallet'
                                    : launchpadMintLock
                                      ? 'locked directly in my Sui Kiosk'
                                      : 'placed in my Sui Kiosk';
                                dispatchToAgent(
                                  `Mint ${qtyNum} NFT "${launchpadMintName.trim() || c.name}" from collection "${c.name}" (${c.collection_id}) with tier="${launchpadMintTier.trim() || 'Standard'}"${descClause}${urlClause}${traitClause}${inviteClause}${
                                    artClause ? `, ${artClause}` : ''
                                  }, ${custodyClause}`
                                );
                              }}
                              style={smallBtnStyle('var(--hig-green-soft)', 'rgba(16,185,129,0.52)', '#6ee7b7')}
                            >
                              ✨ Mint Customized NFT (MCP) →
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ textAlign: 'center', padding: 18, fontSize: 11.5, color: 'rgba(255,255,255,0.55)', background: 'var(--hig-surface-secondary)', borderRadius: 10 }}>
                No launched collections match yet. Open <strong>Contract Studio</strong> to launch the first customizable NFT collection on iWallet!
              </div>
            )}
          </div>

          {/* SECTION 2: SECONDARY KIOSK MARKETPLACE LISTINGS */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--hig-label)' }}>
              🏷️ Secondary Kiosk Listings ({marketplace?.listings?.length ?? 0})
            </div>
            {Array.isArray(marketplace?.listings) && marketplace.listings.length > 0 ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
                {marketplace.listings.map((item: any) => (
                  <div
                    key={item.nft_id}
                    style={{
                      background: 'var(--hig-surface-secondary)',
                      border: '1px solid var(--hig-separator)',
                      borderRadius: 12,
                      padding: 10,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        position: 'relative',
                        width: '100%',
                        aspectRatio: '1 / 1',
                        borderRadius: 10,
                        overflow: 'hidden',
                        border: '1px solid var(--hig-tint-border)',
                        background: 'rgba(18, 10, 8, 0.88)',
                      }}
                    >
                      <img
                        src={
                          item.image_url && !String(item.image_url).includes('iwallet.sui/nft/')
                            ? resolveDiceBearDisplayUrl(item.image_url)
                            : getFallbackNftArtworkUrl(item.name, item.template_kind)
                        }
                        alt={item.name}
                        onError={(e) => {
                          const target = e.currentTarget;
                          const fallback = getFallbackNftArtworkUrl(item.name, item.template_kind);
                          if (target.src !== fallback) target.src = fallback;
                        }}
                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                      />
                      <span
                        style={{
                          position: 'absolute',
                          top: 6,
                          left: 6,
                          fontSize: 9,
                          fontWeight: 700,
                          padding: '2px 7px',
                          borderRadius: 999,
                          background: item.isExternal ? 'rgba(8, 30, 48, 0.88)' : 'rgba(33, 6, 0, 0.84)',
                          border: item.isExternal
                            ? '1px solid rgba(56, 189, 248, 0.5)'
                            : '1px solid var(--hig-tint-border)',
                          color: item.isExternal ? '#7dd3fc' : '#ffddd1',
                          backdropFilter: 'blur(6px)',
                        }}
                      >
                        {item.isExternal ? '🌐 External Sui' : templateLabel(item.template_kind)}
                      </span>
                      {(item.lockEnforced || item.requiresKioskLock) && (
                        <span
                          style={{
                            position: 'absolute',
                            top: 6,
                            right: 6,
                            fontSize: 9,
                            fontWeight: 700,
                            padding: '2px 6px',
                            borderRadius: 999,
                            background: 'var(--hig-surface)',
                            border: '1px solid rgba(251, 191, 36, 0.4)',
                            color: 'var(--hig-orange)',
                          }}
                        >
                          🔒 Lock
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: '#fff' }}>{item.name}</div>
                    <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.58)' }}>
                      {item.collectionName} · Royalty {item.royaltyPct ?? 0}%
                      {item.totalCostSui && item.totalCostSui > item.priceSui
                        ? ` · Total ${item.totalCostSui} SUI`
                        : ''}
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--hig-green)' }}>
                      {item.priceSui} SUI {item.priceUsd > 0 ? <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.5)' }}>(~${item.priceUsd})</span> : null}
                    </div>
                    {item.autoSettleSupported === false ? (
                      <div
                        style={{
                          fontSize: 10,
                          color: 'var(--hig-label-secondary)',
                          background: 'rgba(148,163,184,0.12)',
                          border: '1px solid rgba(148,163,184,0.28)',
                          borderRadius: 8,
                          padding: '6px 8px',
                          textAlign: 'center',
                        }}
                      >
                        Custom TransferPolicy rule (manual settle)
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          dispatchToAgent(
                            item.isExternal && item.sellerKioskId
                              ? `Buy listed Kiosk NFT "${item.name}" (${item.nft_id}) from seller kiosk ${item.sellerKioskId}${item.nft_type ? ` (type ${item.nft_type})` : ''} for ${item.priceSui} SUI`
                              : `Buy listed Kiosk NFT "${item.name}" (${item.nft_id}) for ${item.priceSui} SUI`
                          )
                        }
                        style={smallBtnStyle('rgba(16,185,129,0.2)', 'rgba(16,185,129,0.48)', '#6ee7b7')}
                      >
                        ⚡ Buy via ZK Agent (MCP)
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ textAlign: 'center', padding: 16, fontSize: 11, color: 'rgba(255,255,255,0.5)', background: 'var(--hig-surface-secondary)', borderRadius: 10 }}>
                No secondary Kiosk listings yet. List any minted NFT from <strong>My Kiosk</strong> to trade it here!
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: GENERIC MOVE 2024 CONTRACT LAUNCH STUDIO */}
      {subTab === 'launch' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, overflowY: 'auto' }}>
          {/* 6-Archetype Template Selector */}
          <div
            style={{
              background: 'var(--hig-surface-secondary)',
              border: '1px solid var(--hig-separator)',
              borderRadius: 12,
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--hig-label)' }}>
                1. Generic Move 2024 Contract Template
              </div>
              <span style={{ fontSize: 10, color: templateCatalog?.suiCliAvailable ? '#6ee7b7' : '#fcd34d' }}>
                {templateCatalog?.suiCliAvailable ? '✓ Sui Move 2024 Compiler Ready' : '⚡ Shared Fast Mode Ready'}
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 6 }}>
              {templates.map((tpl: any) => {
                const selected = templateKind === tpl.kind;
                return (
                  <button
                    key={tpl.kind}
                    type="button"
                    onClick={() => {
                      const nextTpl = tpl.kind as TemplateKind;
                      setTemplateKind(nextTpl);
                      if (!collMintAccessCustom) {
                        setCollMintAccess(defaultMintAccessForTemplate(nextTpl));
                      }
                    }}
                    style={{
                      textAlign: 'left',
                      padding: '8px 9px',
                      borderRadius: 9,
                      cursor: 'pointer',
                      background: selected ? 'var(--hig-tint-soft)' : 'rgba(255,255,255,0.03)',
                      border: selected ? '1px solid var(--hig-tint-border)' : '1px solid var(--hig-separator)',
                    }}
                  >
                    <div style={{ fontSize: 11, fontWeight: 800, color: selected ? '#fff1ec' : '#e2e8f0' }}>
                      {templateLabel(tpl.kind)}
                    </div>
                    <div style={{ fontSize: 9.5, color: 'rgba(255,255,255,0.55)', marginTop: 2 }}>
                      {tpl.tagline}
                    </div>
                  </button>
                );
              })}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <input style={inputStyle} value={collName} onChange={(e) => setCollName(e.target.value)} placeholder="Contract / Event Name (e.g. Lagos Tech Fest)" />
              <input style={inputStyle} value={collSymbol} onChange={(e) => setCollSymbol(e.target.value)} placeholder="Symbol (e.g. LTF26)" />
              <input style={inputStyle} value={collMaxSupply} onChange={(e) => setCollMaxSupply(e.target.value)} placeholder="Max Supply (0 = open)" />
              <input style={inputStyle} value={collMintPrice} onChange={(e) => setCollMintPrice(e.target.value)} placeholder="Public Mint Price (SUI)" />
              {!isSoulboundSelected && (
                <input style={inputStyle} value={collRoyaltyPct} onChange={(e) => setCollRoyaltyPct(e.target.value)} placeholder="Kiosk Royalty % (0-25)" />
              )}
              <AppleOptionPicker
                title="Deployment Mode"
                ariaLabel="Move contract deployment mode"
                value={deploymentMode}
                onChange={(val) => setDeploymentMode(val as 'dedicated_contract' | 'shared_fast')}
                options={[
                  {
                    value: 'dedicated_contract',
                    label: 'Dedicated Move 2024 Package',
                    subtitle: 'Unique on-chain type per collection',
                  },
                  {
                    value: 'shared_fast',
                    label: 'Shared Fast Mode',
                    subtitle: 'Instant launch via nft-protocol',
                  },
                ]}
              />
            </div>

            {/* Archetype-Specific Fields */}
            {templateKind === 'event_ticket' && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <input style={inputStyle} value={eventVenue} onChange={(e) => setEventVenue(e.target.value)} placeholder="Venue" />
                <input style={inputStyle} value={eventSeatSection} onChange={(e) => setEventSeatSection(e.target.value)} placeholder="Default Seat Section (VIP/GA)" />
              </div>
            )}
            {templateKind === 'membership_pass' && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <input style={inputStyle} value={passTier} onChange={(e) => setPassTier(e.target.value)} placeholder="Default Tier (Founder/VIP)" />
                <input style={inputStyle} value={passPerks} onChange={(e) => setPassPerks(e.target.value)} placeholder="Perks summary" />
              </div>
            )}
            {templateKind === 'gaming_asset' && (
              <input style={inputStyle} value={gameClass} onChange={(e) => setGameClass(e.target.value)} placeholder="Default Character / Item Class" />
            )}
            {templateKind === 'soulbound_badge' && (
              <input style={inputStyle} value={credentialType} onChange={(e) => setCredentialType(e.target.value)} placeholder="Credential Type (e.g. Hackathon Winner)" />
            )}
            {templateKind === 'custom' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--hig-label-secondary)' }}>Custom Typed Move Fields</div>
                {customFields.map((cf, idx) => (
                  <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1fr 80px 1fr auto', gap: 6 }}>
                    <input
                      style={inputStyle}
                      value={cf.name}
                      onChange={(e) => {
                        const copy = [...customFields];
                        copy[idx] = { ...copy[idx]!, name: e.target.value };
                        setCustomFields(copy);
                      }}
                      placeholder="field_name"
                    />
                    <AppleOptionPicker
                      title="Field Type"
                      ariaLabel="Move field type"
                      value={cf.type}
                      onChange={(val) => {
                        const copy = [...customFields];
                        copy[idx] = { ...copy[idx]!, type: val as any };
                        setCustomFields(copy);
                      }}
                      options={[
                        { value: 'string', label: 'string' },
                        { value: 'u64', label: 'u64' },
                        { value: 'bool', label: 'bool' },
                        { value: 'address', label: 'address' },
                      ]}
                    />
                    <input
                      style={inputStyle}
                      value={cf.defaultValue}
                      onChange={(e) => {
                        const copy = [...customFields];
                        copy[idx] = { ...copy[idx]!, defaultValue: e.target.value };
                        setCustomFields(copy);
                      }}
                      placeholder="default"
                    />
                    <button
                      type="button"
                      onClick={() => setCustomFields(customFields.filter((_, i) => i !== idx))}
                      style={smallBtnStyle('rgba(239,68,68,0.14)', 'rgba(239,68,68,0.35)', '#fca5a5')}
                    >
                      ✕
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setCustomFields([...customFields, { name: '', type: 'string', defaultValue: '' }])
                  }
                  style={{ ...smallBtnStyle('rgba(255,255,255,0.06)', 'rgba(255,255,255,0.16)', '#e2e8f0'), alignSelf: 'flex-start' }}
                >
                  + Add Custom Move Field
                </button>
              </div>
            )}

            <input style={inputStyle} value={collDesc} onChange={(e) => setCollDesc(e.target.value)} placeholder="Description (optional)" />
            <input
              style={inputStyle}
              value={collProjectUrl}
              onChange={(e) => setCollProjectUrl(e.target.value)}
              placeholder="Company / Startup / DAO / Project Website URL (optional — e.g. https://acme.xyz, defaults to iWallet)"
            />

            {/* Mint Access & Authorization Policy Selector */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
                padding: '9px 10px',
                borderRadius: 10,
                background: 'rgba(139,92,246,0.06)',
                border: '1px solid rgba(167,139,250,0.22)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--hig-label)' }}>
                  Mint Access &amp; Authorization Policy
                </span>
                <span style={{ fontSize: 9.5, color: '#c4b5fd' }}>
                  {collMintAccess === 'community'
                    ? 'Anyone on iWallet can mint'
                    : collMintAccess === 'private'
                      ? 'Strictly creator-only (locked on-chain)'
                      : 'Non-creators must satisfy policy rules'}
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                {(
                  [
                    { id: 'community', title: '🌐 Community', sub: 'Open public mint' },
                    { id: 'private', title: '🔒 Private', sub: 'Creator-only' },
                    { id: 'policy_gated', title: '🛡️ Policy-Gated', sub: 'Auth rules required' },
                  ] as const
                ).map((opt) => {
                  const active = collMintAccess === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setCollMintAccess(opt.id);
                        setCollMintAccessCustom(true);
                      }}
                      style={{
                        textAlign: 'left',
                        padding: '6px 8px',
                        borderRadius: 8,
                        cursor: 'pointer',
                        background: active ? 'rgba(139,92,246,0.26)' : 'rgba(255,255,255,0.03)',
                        border: active ? '1px solid rgba(167,139,250,0.62)' : '1px solid var(--hig-separator)',
                      }}
                    >
                      <div style={{ fontSize: 10.5, fontWeight: 800, color: active ? '#f5f3ff' : '#e2e8f0' }}>
                        {opt.title}
                      </div>
                      <div style={{ fontSize: 9, color: 'rgba(255,255,255,0.55)' }}>{opt.sub}</div>
                    </button>
                  );
                })}
              </div>

              {collMintAccess === 'policy_gated' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <input
                    style={inputStyle}
                    value={collAllowlist}
                    onChange={(e) => setCollAllowlist(e.target.value)}
                    placeholder="Allowlist (@alice, bob.iwallet.sui, 0x...)"
                  />
                  <input
                    style={inputStyle}
                    value={collInviteCode}
                    onChange={(e) => setCollInviteCode(e.target.value)}
                    placeholder="Secret Invite / Claim Code (optional)"
                  />
                  <input
                    style={inputStyle}
                    value={collReqCollection}
                    onChange={(e) => setCollReqCollection(e.target.value)}
                    placeholder="Required NFT Collection Gate (name/symbol/0x ID)"
                  />
                  <input
                    style={inputStyle}
                    value={collReqMinCount}
                    onChange={(e) => setCollReqMinCount(e.target.value)}
                    placeholder="Min Required NFTs (default 1)"
                  />
                  <input
                    style={inputStyle}
                    value={collMinSuiBalance}
                    onChange={(e) => setCollMinSuiBalance(e.target.value)}
                    placeholder="Min Vault SUI Balance (e.g. 5)"
                  />
                  <input
                    style={inputStyle}
                    value={collMaxPerWallet}
                    onChange={(e) => setCollMaxPerWallet(e.target.value)}
                    placeholder="Max Mints Per Wallet (e.g. 1)"
                  />
                  <input
                    style={{ ...inputStyle, gridColumn: '1 / -1' }}
                    value={collPolicySummary}
                    onChange={(e) => setCollPolicySummary(e.target.value)}
                    placeholder="Policy Description shown to minters (optional)"
                  />
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: '#ddd6fe', gridColumn: '1 / -1' }}>
                    <input
                      type="checkbox"
                      checked={collRequireSuiNs}
                      onChange={(e) => setCollRequireSuiNs(e.target.checked)}
                    />
                    Require verified on-chain .iwallet.sui SuiNS handle
                  </label>
                </div>
              )}

              {collMintAccess === 'community' && (
                <input
                  style={inputStyle}
                  value={collMaxPerWallet}
                  onChange={(e) => setCollMaxPerWallet(e.target.value)}
                  placeholder="Optional Max Mints Per Wallet (blank or 0 = unlimited)"
                />
              )}
            </div>

            {/* TradePort Launchpad Mechanics: Metadata Lock, Blind Reveal & Multi-Phase Schedule */}
            <div
              style={{
                background: 'rgba(5,7,12,0.52)',
                border: '1px solid var(--hig-tint-border)',
                borderRadius: 10,
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--hig-tint)' }}>
                  🚀 TradePort Drop Mechanics (Metadata Lock · Multi-Phase · Blind Reveal)
                </div>
                <AppleOptionPicker
                  title="Metadata Policy"
                  ariaLabel="Collection metadata mode"
                  value={collMetadataMode}
                  onChange={(val) =>
                    setCollMetadataMode(val as 'minter_customizable' | 'official_locked')
                  }
                  style={{ width: 'auto', minWidth: 210 }}
                  options={[
                    {
                      value: 'minter_customizable',
                      label: 'Minter Customizable Art & Traits',
                      subtitle: 'Holders customize art on mint',
                    },
                    {
                      value: 'official_locked',
                      label: 'Official Locked Drop',
                      subtitle: 'Anti-spoof creator-verified metadata',
                    },
                  ]}
                />
              </div>

              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 10.5, color: 'var(--hig-label)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={collUsePhases}
                    onChange={(e) => setCollUsePhases(e.target.checked)}
                  />
                  Multi-Phase Mint Schedule (OG → WL → Public)
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={collBlindReveal}
                    onChange={(e) => {
                      setCollBlindReveal(e.target.checked);
                      if (e.target.checked) {
                        setCollMutable(true);
                        setCollLockDefault(true);
                      }
                    }}
                  />
                  🔮 Mystery / Blind Reveal Drop
                </label>
              </div>

              {collBlindReveal && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <input
                    style={inputStyle}
                    value={collBlindPlaceholderName}
                    onChange={(e) => setCollBlindPlaceholderName(e.target.value)}
                    placeholder="Mystery Placeholder Name (e.g. Unrevealed Egg)"
                  />
                  <input
                    style={inputStyle}
                    value={collBlindPlaceholderImg}
                    onChange={(e) => setCollBlindPlaceholderImg(e.target.value)}
                    placeholder="Placeholder Image URL (optional default used)"
                  />
                </div>
              )}

              {collUsePhases && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {collPhases.map((ph, idx) => (
                    <div
                      key={idx}
                      style={{
                        padding: 8,
                        borderRadius: 8,
                        background: 'var(--hig-surface-secondary)',
                        border: '1px solid var(--hig-separator)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--hig-tint)' }}>
                          Phase {idx + 1}
                        </span>
                        {collPhases.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setCollPhases((prev) => prev.filter((_, i) => i !== idx))}
                            style={smallBtnStyle('rgba(239,68,68,0.16)', 'rgba(239,68,68,0.38)', '#fca5a5')}
                          >
                            Remove
                          </button>
                        )}
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 0.7fr 0.7fr 0.7fr', gap: 6 }}>
                        <input
                          style={inputStyle}
                          value={ph.name}
                          onChange={(e) =>
                            setCollPhases((prev) =>
                              prev.map((p, i) => (i === idx ? { ...p, name: e.target.value } : p))
                            )
                          }
                          placeholder="Phase Name (OG / Public)"
                        />
                        <input
                          style={inputStyle}
                          value={ph.priceSui}
                          onChange={(e) =>
                            setCollPhases((prev) =>
                              prev.map((p, i) => (i === idx ? { ...p, priceSui: e.target.value } : p))
                            )
                          }
                          placeholder="Price SUI"
                        />
                        <input
                          style={inputStyle}
                          value={ph.maxPerWallet}
                          onChange={(e) =>
                            setCollPhases((prev) =>
                              prev.map((p, i) => (i === idx ? { ...p, maxPerWallet: e.target.value } : p))
                            )
                          }
                          placeholder="Max/Wallet"
                        />
                        <input
                          style={inputStyle}
                          value={ph.phaseSupplyCap}
                          onChange={(e) =>
                            setCollPhases((prev) =>
                              prev.map((p, i) => (i === idx ? { ...p, phaseSupplyCap: e.target.value } : p))
                            )
                          }
                          placeholder="Supply Cap"
                        />
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
                        <input
                          style={inputStyle}
                          value={ph.allowlist}
                          onChange={(e) =>
                            setCollPhases((prev) =>
                              prev.map((p, i) => (i === idx ? { ...p, allowlist: e.target.value } : p))
                            )
                          }
                          placeholder="Allowlist (@handle, 0x…)"
                        />
                        <input
                          style={inputStyle}
                          value={ph.inviteCode}
                          onChange={(e) =>
                            setCollPhases((prev) =>
                              prev.map((p, i) => (i === idx ? { ...p, inviteCode: e.target.value } : p))
                            )
                          }
                          placeholder="Invite Code (optional)"
                        />
                        <input
                          style={inputStyle}
                          value={ph.requiredCollectionRef}
                          onChange={(e) =>
                            setCollPhases((prev) =>
                              prev.map((p, i) =>
                                i === idx ? { ...p, requiredCollectionRef: e.target.value } : p
                              )
                            )
                          }
                          placeholder="Holder Gate Collection"
                        />
                      </div>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() =>
                      setCollPhases((prev) => [
                        ...prev,
                        {
                          name: `Phase ${prev.length + 1}`,
                          priceSui: '1',
                          maxPerWallet: '5',
                          phaseSupplyCap: '',
                          allowlist: '',
                          inviteCode: '',
                          requiredCollectionRef: '',
                        },
                      ])
                    }
                    style={smallBtnStyle('rgba(255,255,255,0.06)', 'rgba(255,255,255,0.16)', '#e2e8f0')}
                  >
                    + Add Mint Phase
                  </button>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', gap: 12, fontSize: 10.5, color: 'var(--hig-label-secondary)', flexWrap: 'wrap' }}>
              {!isSoulboundSelected && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <input type="checkbox" checked={collLockDefault} onChange={(e) => setCollLockDefault(e.target.checked)} />
                  Default Kiosk Lock + TransferPolicy
                </label>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <input type="checkbox" checked={collMutable} onChange={(e) => setCollMutable(e.target.checked)} />
                Mutable Traits &amp; Accessories
              </label>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() =>
                  dispatchToAgent(`Preview and dry-run compile this Move 2024 NFT contract: ${buildContractSpecText()}`)
                }
                style={smallBtnStyle('var(--hig-tint-soft)', 'var(--hig-tint-border)', '#ffddd1')}
              >
                🔍 Preview Move Contract (MCP)
              </button>
              <button
                type="button"
                onClick={() =>
                  dispatchToAgent(`Launch this Move 2024 NFT collection contract on Sui: ${buildContractSpecText()}`)
                }
                style={smallBtnStyle('var(--hig-tint-soft)', 'var(--hig-tint-border)', 'var(--hig-tint-soft)')}
              >
                🚀 Launch Contract via Agent (MCP)
              </button>
            </div>
          </div>

          {/* 2. Agentic DiceBear v11.x Artwork Studio & Custom Collection Uploader */}
          <NftArtStudioCard
            variant="embedded"
            templateKind={templateKind}
            collectionName={collName}
            mintQuantity={Math.max(1, Math.min(10, Math.floor(Number(mintQty) || 1)))}
            onMintQuantityChange={(q) => setMintQty(String(q))}
            headerContextLabel={collName.trim() ? `Collection · ${collName.trim()}` : 'Contract & Mint Studio'}
            onSelectionChange={setArtworkSelection}
          />

          {/* 3. Mint Builder -> Dispatches to Agent MCP */}
          <div
            style={{
              background: 'var(--hig-surface-secondary)',
              border: '1px solid var(--hig-separator)',
              borderRadius: 12,
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--hig-label)' }}>
                3. Mint NFTs via Agent (MCP)
              </div>
              {artworkSelection && (
                <span style={{ fontSize: 10, color: 'var(--hig-tint)', fontFamily: 'monospace' }}>
                  {artworkSelection.mode === 'upload' && artworkSelection.uploadedAssets.length > 0
                    ? `⬆ ${artworkSelection.uploadedAssets.length} custom image(s) linked${
                        artworkSelection.selectedCustomImageUrls?.length
                          ? ` · ✓ ${artworkSelection.selectedCustomImageUrls.length} Unit Pick(s)`
                          : ''
                      }`
                    : `✦ DiceBear 11.x: ${artworkSelection.dicebearStyle} (${artworkSelection.dicebearFormat.toUpperCase()}${
                        artworkSelection.expressionCustomFrames?.length
                          ? ' · 🎭 Custom Face FX'
                          : artworkSelection.expressionPreset
                            ? ` · 🎭 ${artworkSelection.expressionPreset}`
                            : artworkSelection.dicebearAnimated
                              ? ' · ⚡ Animated'
                              : ''
                      }${
                        artworkSelection.dicebearEditionSeeds?.length
                          ? ` · ✓ ${artworkSelection.dicebearEditionSeeds.length} Unit Pick(s)`
                          : ''
                      })`}
                </span>
              )}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <AppleOptionPicker
                title="Select Launched Collection"
                ariaLabel="Choose launched collection to mint"
                placeholder="Choose a launched collection"
                searchable
                searchPlaceholder="Search collections…"
                value={mintCollectionRef}
                onChange={(val) => setMintCollectionRef(val)}
                options={[
                  ...(Array.isArray(portfolio?.collections)
                    ? portfolio.collections.map((c: any) => ({
                        value: String(c.collection_id),
                        label: `${c.name} (${c.symbol})`,
                        subtitle: `My Collection · ${
                          c.mintAccess === 'private'
                            ? 'Private'
                            : c.mintAccess === 'policy_gated'
                              ? 'Policy-Gated'
                              : 'Community'
                        } · Free`,
                      }))
                    : []),
                  ...(Array.isArray(marketplace?.collections)
                    ? marketplace.collections
                        .filter(
                          (c: any) =>
                            (c.publicMintOpen || c.policyGatedOpen) &&
                            (!portfolio?.identityId ||
                              String(c.creator_identity_id || '').toLowerCase() !==
                                String(portfolio.identityId).toLowerCase())
                        )
                        .map((c: any) => ({
                          value: String(c.collection_id),
                          label: `${c.name} (${c.symbol})`,
                          subtitle: `Community by ${c.creatorHandle || shortHex(c.creator_identity_id)} · ${
                            c.mintPriceSui > 0 ? `${c.mintPriceSui} SUI` : 'Free'
                          }${c.mintPolicy?.requiresInviteCode ? ' · Code Required' : ''}`,
                        }))
                    : []),
                ]}
              />
              <input style={inputStyle} value={mintCollectionRef} onChange={(e) => setMintCollectionRef(e.target.value)} placeholder="Or type collection name, symbol, or 0x ID" />
              <input style={inputStyle} value={mintName} onChange={(e) => setMintName(e.target.value)} placeholder="Custom NFT Name (e.g. VIP Ticket #1)" />
              <input style={inputStyle} value={mintTier} onChange={(e) => setMintTier(e.target.value)} placeholder="Tier / Rarity" />
              <input style={inputStyle} value={mintQty} onChange={(e) => setMintQty(e.target.value)} placeholder="Quantity (1-10)" />
              <input style={inputStyle} value={mintDescription} onChange={(e) => setMintDescription(e.target.value)} placeholder="Custom Description (optional)" />
            </div>
            <input style={inputStyle} value={mintTraits} onChange={(e) => setMintTraits(e.target.value)} placeholder="Custom Traits (key=value, key2=value2)" />
            <input
              style={inputStyle}
              value={mintProjectUrl}
              onChange={(e) => setMintProjectUrl(e.target.value)}
              placeholder="Optional Project / Organization Website URL (e.g. https://yourproject.xyz)"
            />
            <input style={inputStyle} value={mintRecipient} onChange={(e) => setMintRecipient(e.target.value)} placeholder="Optional recipient @user / .iwallet.sui / 0x..." />
            <input
              style={inputStyle}
              value={mintInviteCode}
              onChange={(e) => setMintInviteCode(e.target.value)}
              placeholder="Optional Authorization Invite / Claim Code (for code-gated collections)"
            />
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10.5, color: 'var(--hig-label-secondary)' }}>
              <input type="checkbox" checked={mintLock} onChange={(e) => setMintLock(e.target.checked)} />
              Lock directly in my Sui Kiosk on mint
            </label>
            <button
              type="button"
              onClick={() => {
                const artClause = buildArtworkSpecClause();
                const descClause = mintDescription.trim() ? `, description="${mintDescription.trim()}"` : '';
                const cleanMintUrl = normalizeClientProjectUrl(mintProjectUrl || collProjectUrl);
                const urlClause = cleanMintUrl ? `, projectUrl="${cleanMintUrl}"` : '';
                const inviteClause = mintInviteCode.trim() ? `, inviteCode="${mintInviteCode.trim()}"` : '';
                dispatchToAgent(
                  `Mint ${mintQty || 1} NFT "${mintName.trim() || 'Genesis Edition'}"${
                    mintCollectionRef.trim() ? ` from collection "${mintCollectionRef.trim()}"` : ''
                  } with tier="${mintTier}"${descClause}${urlClause}${inviteClause}, traits (${mintTraits})${artClause ? `, ${artClause}` : ''}, ${
                    mintRecipient.trim()
                      ? `sent to ${mintRecipient.trim()}`
                      : mintLock
                        ? 'locked directly in my Sui Kiosk'
                        : 'placed in my Sui Kiosk'
                  }`
                );
              }}
              style={{ ...smallBtnStyle('rgba(16,185,129,0.2)', 'rgba(16,185,129,0.48)', '#6ee7b7'), alignSelf: 'flex-start' }}
            >
              ✨ Mint via Agent (MCP) →
            </button>
          </div>
        </div>
      )}

      {/* TAB 4: LIVE SUI NFT MARKET PULSE */}
      {subTab === 'pulse' && (
        <SuiMarketIntelTerminal mode="nfts" onAskCopilot={onAskCopilot} />
      )}

      {/* Full-Screen 3D Stacked Avatar Deck for Community Launchpad Collections */}
      {launchpadDeckCollection && (() => {
        const spec = launchpadDeckCollection.artworkSpec || {};
        const uploadedUrls: string[] = Array.isArray(spec.customImageUrls)
          ? spec.customImageUrls.filter((u: unknown) => typeof u === 'string' && /^https?:\/\//i.test(u))
          : [];
        const isUploadCollection = spec.source === 'uploaded' && uploadedUrls.length > 0;
        const deckUploadedAssets: UploadedArtAssetClient[] = uploadedUrls.map((url, idx) => ({
          id: `coll-up-${idx}`,
          filename: `${launchpadDeckCollection.name} #${idx + 1}`,
          url,
          mimeType: 'image/png',
          sizeBytes: 0,
        }));
        const matchedPalette =
          DICEBEAR_PALETTES.find((p) => p.backgroundColor === spec.dicebearBackground)?.id ||
          'obsidian_violet';
        const deckQty = Math.max(1, Math.min(10, Math.floor(Number(launchpadMintQty) || 1)));
        return (
          <NftAvatarDeckModal
            open={Boolean(launchpadDeckCollection)}
            onClose={() => setLaunchpadDeckCollection(null)}
            mode={isUploadCollection ? 'upload' : 'dicebear'}
            styleSlug={(spec.dicebearStyle || 'adventurer') as DiceBearStyleSlug}
            collectionName={launchpadDeckCollection.name}
            seedPrefix={spec.dicebearSeedPrefix || launchpadDeckCollection.name || 'collection'}
            paletteId={matchedPalette}
            format={(spec.dicebearFormat === 'png' ? 'png' : 'svg') as DiceBearFormat}
            liveMotion={spec.dicebearAnimated !== false}
            expressionPreset={(spec.expressionPreset || null) as ExpressionAnimationPresetId | null}
            expressionMotion={(spec.expressionMotion || 'still') as ExpressionMotionMode}
            expressionSpeed={typeof spec.expressionSpeed === 'number' ? spec.expressionSpeed : 1}
            useCustomFrames={
              Array.isArray(spec.expressionCustomFrames) && spec.expressionCustomFrames.length >= 2
            }
            customFrames={
              Array.isArray(spec.expressionCustomFrames) ? spec.expressionCustomFrames : []
            }
            uploadedAssets={deckUploadedAssets}
            mintQuantity={deckQty}
            onMintQuantityChange={(q) => setLaunchpadMintQty(String(q))}
            selectedUnitPicks={launchpadCollectionUnitPicks}
            onSelectedUnitPicksChange={setLaunchpadCollectionUnitPicks}
            headerContextLabel={`Community Collection · Pick exact avatar per unit`}
            readOnlyStyle={true}
          />
        );
      })()}
    </div>
  );
}
