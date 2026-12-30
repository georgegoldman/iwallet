'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { backendFetch } from '../lib/backendFetch';
import { getBackendBaseUrl } from '../lib/googleAuth';
import NftAvatarDeckModal from './NftAvatarDeckModal';
import {
  ANIMATED_DICEBEAR_STYLES,
  buildDiceBearEditionBatchClient,
  buildDiceBearExpressionPreviewUrlClient,
  buildDiceBearUrlClient,
  DICEBEAR_API_VERSION,
  DICEBEAR_CATEGORIES,
  DICEBEAR_PALETTES,
  DICEBEAR_STYLES,
  EXPRESSION_ANIMATION_PRESETS_CLIENT,
  EXPRESSION_SUPPORTED_STYLES_CLIENT,
  formatProjectUrlHost,
  getDiceBearPalette,
  getDiceBearStyle,
  normalizeClientProjectUrl,
  recommendDiceBearStylesForTemplate,
  sanitizeSeedClient,
  supportsFaceExpressionAnimationClient,
  type DiceBearCategoryId,
  type DiceBearFormat,
  type DiceBearStyleSlug,
  type ExpressionAnimationPresetId,
  type ExpressionMotionMode,
  type NftArtStudioPayloadClient,
  type NftArtworkSelection,
  type NftTemplateKindClient,
  type UploadedArtAssetClient,
} from '../lib/dicebearCatalog';

export interface NftArtStudioCardProps {
  /** `inline` renders inside AI Chat/Voice Stage as a live artwork selector/uploader synced to the autonomous agent; `embedded` integrates inside Contract Studio drawer. */
  variant?: 'inline' | 'embedded';
  /** True when already hosted inside the unified A2UI portal modal (renders collection grid directly without a nested modal). */
  inModal?: boolean;
  /** True when the user explicitly deselected default auto-pick in the parent surface. */
  autoPickDismissed?: boolean;
  onAutoPickDismissedChange?: (dismissed: boolean) => void;
  initialPayload?: NftArtStudioPayloadClient | null;
  /** Hydrates previously clicked per-unit DiceBear seeds when reopening the A2UI modal. */
  initialSelectedSeeds?: string[];
  /** Hydrates previously selected uploaded image URLs when reopening the A2UI modal. */
  initialSelectedUploadUrls?: string[];
  templateKind?: NftTemplateKindClient;
  collectionName?: string;
  /** Number of NFT units the user is minting (enables exact per-unit avatar picking inside the full-screen 3D deck). */
  mintQuantity?: number;
  onMintQuantityChange?: (qty: number) => void;
  /** Optional context pill displayed in the full-screen avatar deck header. */
  headerContextLabel?: string;
  /** Whether to show the optional company/startup/DAO/project website URL input inside this card (defaults true for inline chat mode). */
  showProjectUrlInput?: boolean;
  isMobile?: boolean;
  /** True only when this inline card was opened in the active session (prevents hydrated historical cards from hijacking selection on page load). */
  isActiveSessionCard?: boolean;
  onUserActivate?: () => void;
  onSelectionChange?: (selection: NftArtworkSelection) => void;
}

const MAX_CLIENT_UPLOAD_FILES = 20;
const UPLOAD_CHUNK_SIZE = 4;

function templateDisplayBadge(kind: NftTemplateKindClient): string {
  switch (kind) {
    case 'event_ticket':
      return '🎫 Event Ticket';
    case 'membership_pass':
      return '🪪 Membership Pass';
    case 'gaming_asset':
      return '⚔️ Gaming Asset';
    case 'soulbound_badge':
      return '🛡️ Soulbound Badge';
    case 'custom':
      return '🧩 Custom Move';
    default:
      return '🎨 Collectible / PFP';
  }
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      resolve(result);
    };
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export default function NftArtStudioCard({
  variant = 'inline',
  inModal = false,
  autoPickDismissed = false,
  onAutoPickDismissedChange,
  initialPayload,
  initialSelectedSeeds,
  initialSelectedUploadUrls,
  templateKind: propTemplateKind,
  collectionName: propCollectionName,
  mintQuantity: propMintQuantity,
  onMintQuantityChange,
  headerContextLabel,
  showProjectUrlInput,
  isMobile = false,
  isActiveSessionCard = false,
  onUserActivate,
  onSelectionChange,
}: NftArtStudioCardProps) {
  const [userActivated, setUserActivated] = useState(false);
  const isLockedCollection = Boolean(initialPayload?.lockedCollectionStyle);
  const lockedCollectionLabel =
    initialPayload?.lockedCollectionName ||
    propCollectionName ||
    initialPayload?.collectionName ||
    'Collection';
  const lockedStartEdition = Math.max(1, Math.floor(Number(initialPayload?.startEdition) || 1));
  const effectiveTemplate: NftTemplateKindClient =
    propTemplateKind || initialPayload?.templateKind || 'collectible_pfp';

  const recommendedStyles = useMemo(
    () =>
      initialPayload?.recommendedStyles?.length
        ? initialPayload.recommendedStyles
        : recommendDiceBearStylesForTemplate(effectiveTemplate),
    [effectiveTemplate, initialPayload?.recommendedStyles]
  );
  const recommendedSet = useMemo(() => new Set<DiceBearStyleSlug>(recommendedStyles), [recommendedStyles]);

  const [mode, setMode] = useState<'dicebear' | 'upload'>(initialPayload?.mode || 'dicebear');
  const [activeCategory, setActiveCategory] = useState<
    DiceBearCategoryId | 'recommended' | 'animated' | 'expressive'
  >(initialPayload?.selectedCategoryId || 'recommended');
  const [styleSearch, setStyleSearch] = useState('');
  const [selectedStyle, setSelectedStyle] = useState<DiceBearStyleSlug>(
    initialPayload?.selectedStyle || recommendedStyles[0] || 'voxel-art'
  );
  const [paletteId, setPaletteId] = useState<string>(
    initialPayload?.selectedPaletteId ||
      getDiceBearStyle(initialPayload?.selectedStyle || recommendedStyles[0]).defaultPaletteId
  );
  const [format, setFormat] = useState<DiceBearFormat>(initialPayload?.format || 'svg');
  const [liveMotion, setLiveMotion] = useState<boolean>(initialPayload?.animated !== false);
  const [seedPrefix, setSeedPrefix] = useState<string>(
    initialPayload?.seedPrefix || propCollectionName || 'iwallet-genesis'
  );
  const [seedNonce, setSeedNonce] = useState<number>(0);
  const [visibleAvatarCount, setVisibleAvatarCount] = useState<number>(() => {
    const seeds = Array.isArray(initialSelectedSeeds) ? initialSelectedSeeds : [];
    let maxOffset = 0;
    for (const s of seeds) {
      const m = /-ed-(\d+)$/.exec(s);
      if (m) {
        const ed = Number(m[1]);
        if (Number.isFinite(ed) && ed >= lockedStartEdition) {
          maxOffset = Math.max(maxOffset, ed - lockedStartEdition + 1);
        }
      }
    }
    return Math.min(120, Math.max(24, Math.ceil(maxOffset / 24) * 24));
  });

  // Full-screen 3D stacked avatar deck viewer, collection avatar gallery modal & per-unit mint picker state
  const [deckOpen, setDeckOpen] = useState<boolean>(false);
  const [galleryModalOpen, setGalleryModalOpen] = useState<boolean>(false);
  const [portalMounted, setPortalMounted] = useState<boolean>(false);

  useEffect(() => {
    setPortalMounted(true);
  }, []);

  useEffect(() => {
    if (!galleryModalOpen || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGalleryModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [galleryModalOpen]);
  const [localMintQty, setLocalMintQty] = useState<number>(
    Math.max(1, Math.min(10, Math.floor(Number(propMintQuantity ?? initialPayload?.quantity ?? 1) || 1)))
  );
  const effectiveMintQty = Math.max(
    1,
    Math.min(10, Math.floor(Number(propMintQuantity ?? localMintQty) || 1))
  );
  const initialDefaultLockedPicks = useMemo(() => {
    if (!isLockedCollection) return [] as string[];
    const initMode = initialPayload?.mode || 'dicebear';
    const initQty = Math.max(
      1,
      Math.min(10, Math.floor(Number(propMintQuantity ?? initialPayload?.quantity ?? 1) || 1))
    );
    if (initMode === 'upload') {
      const urls = Array.isArray(initialPayload?.customImageUrls)
        ? initialPayload.customImageUrls.filter(
            (u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u.trim())
          )
        : [];
      return urls.slice(0, initQty);
    }
    const initStyleSlug = initialPayload?.selectedStyle || recommendedStyles[0] || 'voxel-art';
    const initSeed = sanitizeSeedClient(
      initialPayload?.seedPrefix ||
        propCollectionName ||
        initialPayload?.collectionName ||
        getDiceBearStyle(initStyleSlug).sampleSeed
    );
    return Array.from({ length: initQty }, (_, i) => `${initSeed}-ed-${lockedStartEdition + i}`);
  }, [
    isLockedCollection,
    initialPayload?.mode,
    initialPayload?.quantity,
    initialPayload?.customImageUrls,
    initialPayload?.selectedStyle,
    initialPayload?.seedPrefix,
    initialPayload?.collectionName,
    propMintQuantity,
    propCollectionName,
    recommendedStyles,
    lockedStartEdition,
  ]);

  const [selectedUnitPicks, setSelectedUnitPicks] = useState<Array<string | null>>(() => {
    const initMode = initialPayload?.mode || 'dicebear';
    if (
      initMode === 'upload' &&
      Array.isArray(initialSelectedUploadUrls) &&
      initialSelectedUploadUrls.length > 0
    ) {
      return initialSelectedUploadUrls.slice(0, 10);
    }
    if (
      initMode !== 'upload' &&
      Array.isArray(initialSelectedSeeds) &&
      initialSelectedSeeds.length > 0
    ) {
      return initialSelectedSeeds.slice(0, 10);
    }
    if (isLockedCollection && inModal && !autoPickDismissed && initialDefaultLockedPicks.length > 0) {
      return initialDefaultLockedPicks;
    }
    return [];
  });

  const [isUsingAutoPick, setIsUsingAutoPick] = useState<boolean>(() => {
    if (!isLockedCollection || !inModal || autoPickDismissed) return false;
    const initMode = initialPayload?.mode || 'dicebear';
    const existing =
      initMode === 'upload' ? initialSelectedUploadUrls : initialSelectedSeeds;
    if (!Array.isArray(existing) || existing.length === 0) {
      return initialDefaultLockedPicks.length > 0;
    }
    return (
      existing.length === initialDefaultLockedPicks.length &&
      existing.every((v, idx) => v === initialDefaultLockedPicks[idx])
    );
  });

  // Static Face Expression Animator state (hydrated from locked collection or configured live in 3D viewer)
  const [expressionPreset, setExpressionPreset] = useState<ExpressionAnimationPresetId | null>(
    initialPayload?.expressionPreset || null
  );
  const [expressionMotion, setExpressionMotion] = useState<ExpressionMotionMode>(
    initialPayload?.expressionMotion || 'still'
  );
  const [expressionSpeed, setExpressionSpeed] = useState<number>(
    typeof initialPayload?.expressionSpeed === 'number' ? initialPayload.expressionSpeed : 1
  );
  const [useCustomFrames, setUseCustomFrames] = useState<boolean>(
    Boolean(initialPayload?.expressionCustomFrames && initialPayload.expressionCustomFrames.length >= 2)
  );
  const [customFrames, setCustomFrames] = useState<Array<Record<string, string>>>(
    Array.isArray(initialPayload?.expressionCustomFrames) ? initialPayload.expressionCustomFrames : []
  );

  // Custom Collection Uploader + Direct Image URL + Organization Project Link state
  const [uploadedAssets, setUploadedAssets] = useState<UploadedArtAssetClient[]>(() =>
    Array.isArray(initialPayload?.customImageUrls)
      ? initialPayload.customImageUrls
          .filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u.trim()))
          .map((url, idx) => ({
            id: `coll-art-${idx}-${url.slice(-8)}`,
            filename: `${lockedCollectionLabel} #${idx + 1}`,
            url: url.trim(),
            mimeType: 'image/png',
            sizeBytes: 0,
          }))
      : []
  );
  const [uploading, setUploading] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [imageUrlInput, setImageUrlInput] = useState('');
  const [projectUrlInput, setProjectUrlInput] = useState<string>(initialPayload?.projectUrl || '');
  const [hoveredStyle, setHoveredStyle] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const lastEmittedSelectionKeyRef = useRef<string>('');
  const shouldShowProjectUrl = showProjectUrlInput ?? variant === 'inline';
  const normalizedProjectUrl = useMemo(
    () => normalizeClientProjectUrl(projectUrlInput),
    [projectUrlInput]
  );
  const projectUrlHasInvalidDraft = Boolean(projectUrlInput.trim() && !normalizedProjectUrl);

  // Sync collectionName changes cleanly in embedded studio mode (never clobber locked collection's seedPrefix)
  useEffect(() => {
    if (variant === 'embedded' && !isLockedCollection && propCollectionName?.trim()) {
      setSeedPrefix(sanitizeSeedClient(propCollectionName, 'iwallet-genesis'));
    }
  }, [variant, isLockedCollection, propCollectionName]);

  const activePalette = useMemo(() => getDiceBearPalette(paletteId), [paletteId]);
  const effectiveBackgroundColor = useMemo(() => {
    if (isLockedCollection && initialPayload?.backgroundColor?.trim()) {
      return initialPayload.backgroundColor.trim();
    }
    return activePalette.backgroundColor;
  }, [isLockedCollection, initialPayload?.backgroundColor, activePalette.backgroundColor]);
  const activeStyleDesc = useMemo(() => getDiceBearStyle(selectedStyle), [selectedStyle]);
  const styleSupportsExpr = useMemo(
    () => supportsFaceExpressionAnimationClient(selectedStyle),
    [selectedStyle]
  );

  // Reset custom per-style expression frames & per-unit picks ONLY when switching styles after mount
  const prevStyleRef = useRef<DiceBearStyleSlug>(selectedStyle);
  useEffect(() => {
    if (prevStyleRef.current === selectedStyle) return;
    prevStyleRef.current = selectedStyle;
    setUseCustomFrames(false);
    setCustomFrames([]);
    setSelectedUnitPicks([]);
    if (!supportsFaceExpressionAnimationClient(selectedStyle)) {
      setExpressionPreset(null);
    }
  }, [selectedStyle]);

  // Clear per-unit picks ONLY when switching between DiceBear and Upload mode after mount
  const prevModeRef = useRef<'dicebear' | 'upload'>(mode);
  useEffect(() => {
    if (prevModeRef.current === mode) return;
    prevModeRef.current = mode;
    setSelectedUnitPicks([]);
  }, [mode]);

  const effectiveCustomFrames = useMemo(
    () => (useCustomFrames && customFrames.length >= 2 ? customFrames : undefined),
    [useCustomFrames, customFrames]
  );
  const activeExprPreset = styleSupportsExpr ? expressionPreset : null;
  const hasActiveExpressionAnim =
    styleSupportsExpr &&
    format === 'svg' &&
    Boolean(activeExprPreset || effectiveCustomFrames);

  const effectiveSeed = useMemo(() => {
    const clean = sanitizeSeedClient(
      seedPrefix || propCollectionName || initialPayload?.collectionName || activeStyleDesc.sampleSeed
    );
    return seedNonce > 0 ? `${clean}-v${seedNonce}` : clean;
  }, [seedPrefix, propCollectionName, initialPayload?.collectionName, activeStyleDesc.sampleSeed, seedNonce]);

  const activePickedSeeds = useMemo(
    () =>
      mode === 'dicebear'
        ? selectedUnitPicks
            .slice(0, effectiveMintQty)
            .filter((v): v is string => Boolean(v && v.trim()))
        : [],
    [mode, selectedUnitPicks, effectiveMintQty]
  );

  const activePickedUploadUrls = useMemo(
    () =>
      mode === 'upload'
        ? selectedUnitPicks
            .slice(0, effectiveMintQty)
            .filter((v): v is string => Boolean(v && /^https?:\/\//i.test(v)))
        : [],
    [mode, selectedUnitPicks, effectiveMintQty]
  );

  const visibleStyles = useMemo(() => {
    const q = styleSearch.trim().toLowerCase();
    if (q) {
      return DICEBEAR_STYLES.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.slug.includes(q) ||
          s.tagline.toLowerCase().includes(q) ||
          s.creator.toLowerCase().includes(q) ||
          (q === 'animated' && s.animated) ||
          ((q === 'expression' || q === 'expressions' || q === 'face' || q === 'faces') &&
            EXPRESSION_SUPPORTED_STYLES_CLIENT.has(s.slug)) ||
          s.vibeTags.some((t) => t.toLowerCase().includes(q))
      );
    }
    if (activeCategory === 'recommended') {
      const picks = recommendedStyles
        .map((slug) => DICEBEAR_STYLES.find((s) => s.slug === slug))
        .filter((s): s is (typeof DICEBEAR_STYLES)[number] => Boolean(s));
      return picks.length > 0 ? picks : DICEBEAR_STYLES.slice(0, 6);
    }
    if (activeCategory === 'animated') {
      return ANIMATED_DICEBEAR_STYLES;
    }
    if (activeCategory === 'expressive') {
      return DICEBEAR_STYLES.filter((s) => EXPRESSION_SUPPORTED_STYLES_CLIENT.has(s.slug));
    }
    return DICEBEAR_STYLES.filter((s) => s.categoryId === activeCategory);
  }, [activeCategory, recommendedStyles, styleSearch]);

  const buildLockedAvatarUrl = useCallback(
    (seed: string): string => {
      if (hasActiveExpressionAnim) {
        return buildDiceBearExpressionPreviewUrlClient({
          style: selectedStyle,
          seed,
          preset: activeExprPreset,
          customFrames: effectiveCustomFrames,
          motion: expressionMotion,
          speed: expressionSpeed,
          paletteId: activePalette.id,
          backgroundColor: effectiveBackgroundColor,
          backgroundFill: activePalette.backgroundFill,
        });
      }
      return buildDiceBearUrlClient({
        style: selectedStyle,
        seed,
        format,
        animated: liveMotion,
        paletteId: activePalette.id,
        backgroundColor: effectiveBackgroundColor,
        backgroundFill: activePalette.backgroundFill,
      });
    },
    [
      hasActiveExpressionAnim,
      selectedStyle,
      activeExprPreset,
      effectiveCustomFrames,
      expressionMotion,
      expressionSpeed,
      activePalette.id,
      activePalette.backgroundFill,
      effectiveBackgroundColor,
      format,
      liveMotion,
    ]
  );

  const LOCKED_BATCH_SIZE = 24;
  const MAX_LOCKED_AVATARS = 120;
  const lockedPageItems = useMemo(() => {
    if (!isLockedCollection) return [];
    if (mode === 'upload') {
      return uploadedAssets.map((asset, idx) => ({
        key: `${asset.url}-${idx}`,
        pickValue: asset.url,
        editionLabel: `#${idx + 1}`,
        imageUrl: asset.url,
        caption: asset.filename,
      }));
    }
    return Array.from({ length: visibleAvatarCount }, (_, i) => {
      const edNum = lockedStartEdition + i;
      const seed = `${effectiveSeed}-ed-${edNum}`;
      return {
        key: seed,
        pickValue: seed,
        editionLabel: `#${edNum}`,
        imageUrl: buildLockedAvatarUrl(seed),
        caption: `${lockedCollectionLabel} #${edNum}`,
      };
    });
  }, [
    isLockedCollection,
    mode,
    uploadedAssets,
    lockedStartEdition,
    visibleAvatarCount,
    effectiveSeed,
    buildLockedAvatarUrl,
    lockedCollectionLabel,
  ]);

  const activeLockedPicks = useMemo(
    () => (mode === 'upload' ? activePickedUploadUrls : activePickedSeeds),
    [mode, activePickedUploadUrls, activePickedSeeds]
  );

  const toggleLockedPick = useCallback(
    (pickValue: string) => {
      setIsUsingAutoPick(false);
      setSelectedUnitPicks((prev) => {
        const current = prev
          .slice(0, effectiveMintQty)
          .filter((v): v is string => Boolean(v && v.trim()));
        const existingIdx = current.indexOf(pickValue);
        if (existingIdx >= 0) {
          const next = current.filter((_, i) => i !== existingIdx);
          if (next.length === 0) {
            onAutoPickDismissedChange?.(true);
          }
          return next;
        }
        onAutoPickDismissedChange?.(false);
        if (effectiveMintQty <= 1) {
          return [pickValue];
        }
        if (current.length < effectiveMintQty) {
          return [...current, pickValue];
        }
        return current;
      });
    },
    [effectiveMintQty, onAutoPickDismissedChange]
  );

  // If the user changes Quantity upward inside Details while auto-pick is still active, top up smoothly
  useEffect(() => {
    if (!isLockedCollection || !inModal || !isUsingAutoPick) return;
    if (activeLockedPicks.length >= effectiveMintQty) return;
    const next: string[] = [];
    if (mode === 'upload' && uploadedAssets.length > 0) {
      for (let i = 0; i < effectiveMintQty; i += 1) {
        next.push(uploadedAssets[i % uploadedAssets.length]!.url);
      }
    } else if (mode === 'dicebear') {
      for (let i = 0; i < effectiveMintQty; i += 1) {
        next.push(`${effectiveSeed}-ed-${lockedStartEdition + i}`);
      }
    }
    if (next.length > 0) {
      setSelectedUnitPicks(next);
    }
  }, [
    isLockedCollection,
    inModal,
    isUsingAutoPick,
    activeLockedPicks.length,
    effectiveMintQty,
    mode,
    uploadedAssets,
    effectiveSeed,
    lockedStartEdition,
  ]);

  const handleAutoPickRest = useCallback(() => {
    setSelectedUnitPicks((prev) => {
      const current = prev
        .slice(0, effectiveMintQty)
        .filter((v): v is string => Boolean(v && v.trim()));
      if (current.length >= effectiveMintQty) return current;
      const next = [...current];
      const seen = new Set(next);
      for (const item of lockedPageItems) {
        if (next.length >= effectiveMintQty) break;
        if (!seen.has(item.pickValue)) {
          next.push(item.pickValue);
          seen.add(item.pickValue);
        }
      }
      if (next.length < effectiveMintQty && mode === 'dicebear') {
        let extraEd = lockedStartEdition + visibleAvatarCount;
        while (next.length < effectiveMintQty) {
          const seed = `${effectiveSeed}-ed-${extraEd++}`;
          if (!seen.has(seed)) {
            next.push(seed);
            seen.add(seed);
          }
        }
      } else if (next.length < effectiveMintQty && mode === 'upload' && uploadedAssets.length > 0) {
        let idx = 0;
        while (next.length < effectiveMintQty) {
          next.push(uploadedAssets[idx % uploadedAssets.length]!.url);
          idx++;
        }
      }
      return next;
    });
  }, [
    effectiveMintQty,
    lockedPageItems,
    mode,
    lockedStartEdition,
    visibleAvatarCount,
    effectiveSeed,
    uploadedAssets,
  ]);

  const editionPreviews = useMemo(
    () =>
      buildDiceBearEditionBatchClient({
        style: selectedStyle,
        seedPrefix: effectiveSeed,
        count: 4,
        format,
        animated: liveMotion,
        paletteId: activePalette.id,
        backgroundColor: effectiveBackgroundColor,
        backgroundFill: activePalette.backgroundFill,
        expressionPreset: hasActiveExpressionAnim ? activeExprPreset : null,
        expressionMotion: hasActiveExpressionAnim ? expressionMotion : undefined,
        expressionSpeed: hasActiveExpressionAnim ? expressionSpeed : undefined,
        expressionCustomFrames: hasActiveExpressionAnim ? effectiveCustomFrames : undefined,
      }),
    [
      selectedStyle,
      effectiveSeed,
      format,
      liveMotion,
      activePalette,
      effectiveBackgroundColor,
      hasActiveExpressionAnim,
      activeExprPreset,
      expressionMotion,
      expressionSpeed,
      effectiveCustomFrames,
    ]
  );

  // Notify parent (inline autonomous agent context OR embedded Contract Studio / A2UI) only when artwork selection actually changes
  useEffect(() => {
    const cb = onSelectionChangeRef.current;
    if (!cb) return;
    if (variant === 'inline' && !isActiveSessionCard && !userActivated) return;
    const nextSelection: NftArtworkSelection = {
      mode,
      collectionName: isLockedCollection
        ? lockedCollectionLabel
        : propCollectionName || initialPayload?.collectionName || undefined,
      templateKind: effectiveTemplate,
      ...(normalizedProjectUrl ? { projectUrl: normalizedProjectUrl } : {}),
      dicebearStyle: selectedStyle,
      dicebearCategory: activeStyleDesc.categoryId,
      dicebearSeedPrefix: effectiveSeed,
      ...(activePickedSeeds.length > 0 ? { dicebearEditionSeeds: activePickedSeeds } : {}),
      dicebearPaletteId: activePalette.id,
      dicebearBackground: effectiveBackgroundColor,
      dicebearFormat: format,
      dicebearAnimated: Boolean(
        hasActiveExpressionAnim || (activeStyleDesc.animated && format === 'svg' && liveMotion)
      ),
      expressionPreset: hasActiveExpressionAnim ? activeExprPreset : null,
      expressionMotion: hasActiveExpressionAnim ? expressionMotion : undefined,
      expressionSpeed: hasActiveExpressionAnim ? expressionSpeed : undefined,
      expressionCustomFrames: hasActiveExpressionAnim ? effectiveCustomFrames : undefined,
      previewUrls:
        mode === 'upload' && uploadedAssets.length > 0
          ? activePickedUploadUrls.length > 0
            ? activePickedUploadUrls
            : uploadedAssets.map((a) => a.url)
          : editionPreviews,
      uploadedAssets,
      ...(activePickedUploadUrls.length > 0
        ? { selectedCustomImageUrls: activePickedUploadUrls }
        : {}),
    };
    const dedupKey = JSON.stringify(nextSelection);
    if (lastEmittedSelectionKeyRef.current === dedupKey) return;
    lastEmittedSelectionKeyRef.current = dedupKey;
    cb(nextSelection);
  }, [
    mode,
    isLockedCollection,
    lockedCollectionLabel,
    propCollectionName,
    initialPayload?.collectionName,
    effectiveTemplate,
    selectedStyle,
    activeStyleDesc.categoryId,
    activeStyleDesc.animated,
    effectiveSeed,
    activePickedSeeds,
    activePickedUploadUrls,
    activePalette.id,
    effectiveBackgroundColor,
    format,
    liveMotion,
    hasActiveExpressionAnim,
    activeExprPreset,
    expressionMotion,
    expressionSpeed,
    effectiveCustomFrames,
    editionPreviews,
    uploadedAssets,
    normalizedProjectUrl,
    variant,
    isActiveSessionCard,
    userActivated,
  ]);

  const handleAutoCurate = useCallback(() => {
    const topPick = recommendedStyles[0] || 'glass';
    const desc = getDiceBearStyle(topPick);
    setMode('dicebear');
    setStyleSearch('');
    setActiveCategory('recommended');
    setSelectedStyle(topPick);
    setPaletteId(desc.defaultPaletteId);
    setLiveMotion(true);
    setSeedNonce((n) => n + 1);
  }, [recommendedStyles]);

  const handleUploadFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const rawFiles = Array.from(fileList || []).filter(
        (f) =>
          /^image\/(png|jpeg|jpg|webp|gif|svg\+xml)$/i.test(f.type) ||
          /\.(png|jpe?g|webp|gif|svg)$/i.test(f.name)
      );
      if (rawFiles.length === 0) {
        setUploadError('Please select PNG, JPG, WEBP, GIF, or SVG image files.');
        return;
      }

      const remainingSlots = Math.max(0, MAX_CLIENT_UPLOAD_FILES - uploadedAssets.length);
      if (remainingSlots === 0) {
        setUploadError(`Maximum ${MAX_CLIENT_UPLOAD_FILES} custom images per collection batch.`);
        return;
      }

      const batchFiles = rawFiles.slice(0, remainingSlots);
      setUploading(true);
      setUploadError(null);
      setMode('upload');

      try {
        const newlyUploaded: UploadedArtAssetClient[] = [];
        for (let offset = 0; offset < batchFiles.length; offset += UPLOAD_CHUNK_SIZE) {
          const chunk = batchFiles.slice(offset, offset + UPLOAD_CHUNK_SIZE);
          setUploadProgressText(
            `Hosting ${Math.min(offset + chunk.length, batchFiles.length)} / ${batchFiles.length} NFT image${
              batchFiles.length > 1 ? 's' : ''
            }…`
          );
          const payloadFiles = await Promise.all(
            chunk.map(async (file) => ({
              filename: file.name,
              mimeType: file.type || 'image/png',
              dataBase64: await readFileAsBase64(file),
            }))
          );

          const res = await backendFetch(`${getBackendBaseUrl()}/api/nft-studio/art/upload`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ files: payloadFiles }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data?.ok || !Array.isArray(data?.assets)) {
            throw new Error(data?.error || `Upload failed (HTTP ${res.status})`);
          }
          for (const asset of data.assets) {
            newlyUploaded.push({
              id: `${asset.storageKey || asset.url}-${Math.random().toString(36).slice(2, 6)}`,
              filename: String(asset.filename || 'artwork'),
              url: String(asset.url),
              mimeType: String(asset.mimeType || 'image/png'),
              sizeBytes: Number(asset.sizeBytes || 0),
              storageProvider: asset.storageProvider,
            });
          }
        }
        setUploadedAssets((prev) => [...prev, ...newlyUploaded]);
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : String(err));
      } finally {
        setUploading(false);
        setUploadProgressText('');
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    },
    [uploadedAssets.length]
  );

  const moveUploadedAsset = (idx: number, dir: -1 | 1) => {
    setUploadedAssets((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const tmp = next[idx]!;
      next[idx] = next[target]!;
      next[target] = tmp;
      return next;
    });
  };

  const removeUploadedAsset = (idx: number) => {
    setUploadedAssets((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleAddExternalImageUrl = useCallback(() => {
    const raw = imageUrlInput.trim();
    if (!raw) return;
    let normalized = raw;
    if (raw.startsWith('ipfs://')) {
      normalized = `https://ipfs.io/ipfs/${raw.slice('ipfs://'.length).replace(/^ipfs\//i, '')}`;
    } else if (raw.startsWith('ar://')) {
      normalized = `https://arweave.net/${raw.slice('ar://'.length)}`;
    }
    try {
      const parsed = new URL(normalized);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Image URL must start with https://, http://, ipfs://, or ar://.');
      }
      if (uploadedAssets.length >= MAX_CLIENT_UPLOAD_FILES) {
        setUploadError(`Maximum ${MAX_CLIENT_UPLOAD_FILES} custom images per batch.`);
        return;
      }
      const urlStr = parsed.toString();
      const tail = parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname;
      setUploadedAssets((prev) => [
        ...prev,
        {
          id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          filename: tail.slice(0, 48),
          url: urlStr,
          mimeType: 'image/png',
          sizeBytes: 0,
        },
      ]);
      setImageUrlInput('');
      setUploadError(null);
      setMode('upload');
    } catch (err) {
      setUploadError(
        err instanceof Error
          ? err.message
          : 'Enter a valid public image URL (https://..., ipfs://..., or ar://...).'
      );
    }
  }, [imageUrlInput, uploadedAssets.length]);

  const activeCategoryMeta =
    activeCategory === 'recommended' ||
    activeCategory === 'animated' ||
    activeCategory === 'expressive'
      ? null
      : DICEBEAR_CATEGORIES.find((c) => c.id === activeCategory) || null;

  const markCardInteractive = useCallback(() => {
    if (!userActivated) {
      setUserActivated(true);
    }
    onUserActivate?.();
  }, [userActivated, onUserActivate]);

  const isDirectModalLockedView = isLockedCollection && inModal;

  return (
    <div
      data-interactive-chart="true"
      onPointerDownCapture={markCardInteractive}
      onChangeCapture={markCardInteractive}
      onDropCapture={markCardInteractive}
      style={
        inModal
          ? {
              position: 'relative',
              width: '100%',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              color: 'var(--hig-label)',
            }
          : {
              position: 'relative',
              width: '100%',
              borderRadius: variant === 'inline' ? 18 : 14,
              background: 'var(--hig-surface)',
              border: '1px solid var(--hig-separator)',
              boxShadow:
                variant === 'inline'
                  ? '0 18px 48px var(--hig-surface-secondary), inset 0 1px 0 rgba(255, 255, 255, 0.08)'
                  : '0 8px 24px var(--hig-surface-secondary), inset 0 1px 0 rgba(255, 255, 255, 0.06)',
              padding: isMobile ? 12 : 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              overflow: 'hidden',
              color: 'var(--hig-label)',
            }
      }
    >
      {/* Subtle Ambient Agentic Glow */}
      {!inModal && (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: -60,
            right: -40,
            width: 210,
            height: 210,
            borderRadius: '50%',
            background:
              'radial-gradient(circle, var(--hig-tint-soft) 0%, rgba(179, 35, 0, 0.12) 45%, transparent 72%)',
            pointerEvents: 'none',
          }}
        />
      )}

      {isDirectModalLockedView ? (
        /* SINGLE MINIMALIST COLLECTION GALLERY: Auto-picked by default, 1 button to deselect & choose manually */
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <span style={{ fontSize: 12, color: '#737373' }}>
              {isUsingAutoPick && activeLockedPicks.length > 0
                ? `Auto-picked ${activeLockedPicks.length}`
                : activeLockedPicks.length === effectiveMintQty
                  ? effectiveMintQty === 1
                    ? '1 selected'
                    : `${effectiveMintQty} selected`
                  : activeLockedPicks.length > 0
                    ? `Pick ${effectiveMintQty - activeLockedPicks.length} more`
                    : `Pick ${effectiveMintQty}`}
            </span>

            {activeLockedPicks.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  markCardInteractive();
                  setSelectedUnitPicks([]);
                  setIsUsingAutoPick(false);
                  onAutoPickDismissedChange?.(true);
                }}
                style={{
                  background: 'transparent',
                  border: '1px solid var(--hig-separator)',
                  borderRadius: 6,
                  padding: '4px 10px',
                  color: '#d4d4d4',
                  fontSize: 11.5,
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                {isUsingAutoPick ? 'Deselect auto-pick' : 'Clear'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  markCardInteractive();
                  handleAutoPickRest();
                  setIsUsingAutoPick(true);
                  onAutoPickDismissedChange?.(false);
                }}
                style={{
                  background: 'transparent',
                  border: '1px solid var(--hig-separator)',
                  borderRadius: 6,
                  padding: '4px 10px',
                  color: '#a3a3a3',
                  fontSize: 11.5,
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                Auto-pick
              </button>
            )}
          </div>

          {/* Pure Gallery Grid */}
          {lockedPageItems.length > 0 ? (
            <>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile
                    ? 'repeat(3, minmax(0, 1fr))'
                    : 'repeat(5, minmax(0, 1fr))',
                  gap: 10,
                }}
              >
                {lockedPageItems.map((item) => {
                  const pickedIdx = activeLockedPicks.indexOf(item.pickValue);
                  const isSelected = pickedIdx >= 0;
                  const isSlotsFull =
                    effectiveMintQty > 1 &&
                    !isSelected &&
                    activeLockedPicks.length >= effectiveMintQty;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => {
                        markCardInteractive();
                        toggleLockedPick(item.pickValue);
                      }}
                      title={
                        isSelected
                          ? `Selected #${pickedIdx + 1} — click to deselect`
                          : isSlotsFull
                            ? `All ${effectiveMintQty} selected — click a picked avatar to swap`
                            : item.caption
                      }
                      style={{
                        position: 'relative',
                        padding: 0,
                        borderRadius: 10,
                        overflow: 'hidden',
                        background: '#111111',
                        border: isSelected
                          ? '2px solid #fb3401'
                          : '1px solid var(--hig-separator)',
                        cursor: isSlotsFull ? 'not-allowed' : 'pointer',
                        opacity: isSlotsFull ? 0.38 : 1,
                        transition: 'border-color 0.14s ease, opacity 0.14s ease',
                        display: 'block',
                      }}
                    >
                      <div
                        style={{
                          position: 'relative',
                          width: '100%',
                          aspectRatio: '1 / 1',
                          background: '#111111',
                        }}
                      >
                        <img
                          src={item.imageUrl}
                          alt={item.caption}
                          loading="lazy"
                          style={{
                            width: '100%',
                            height: '100%',
                            objectFit: 'cover',
                            display: 'block',
                          }}
                        />

                        {isSelected && (
                          <span
                            style={{
                              position: 'absolute',
                              top: 6,
                              right: 6,
                              minWidth: 20,
                              height: 20,
                              padding: '0 5px',
                              borderRadius: 999,
                              background: '#fb3401',
                              color: '#ffffff',
                              fontSize: 10.5,
                              fontVariantNumeric: 'tabular-nums',
                              fontWeight: 600,
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            {pickedIdx + 1}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {mode === 'dicebear' && visibleAvatarCount < MAX_LOCKED_AVATARS && (
                <button
                  type="button"
                  onClick={() =>
                    setVisibleAvatarCount((c) =>
                      Math.min(MAX_LOCKED_AVATARS, c + LOCKED_BATCH_SIZE)
                    )
                  }
                  style={{
                    alignSelf: 'center',
                    background: 'transparent',
                    border: 'none',
                    color: '#737373',
                    padding: '6px 12px',
                    fontSize: 12,
                    fontWeight: 500,
                    cursor: 'pointer',
                  }}
                >
                  Load more
                </button>
              )}
            </>
          ) : (
            <div
              style={{
                padding: '28px 16px',
                textAlign: 'center',
                fontSize: 12.5,
                color: '#737373',
              }}
            >
              No artwork found for {lockedCollectionLabel}.
            </div>
          )}
        </div>
      ) : isLockedCollection ? (
        /* STANDALONE FALLBACK: Single-row minimalist trigger + same single-view picker modal */
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <button
            type="button"
            onClick={() => {
              markCardInteractive();
              if (activeLockedPicks.length === 0 && !autoPickDismissed) {
                handleAutoPickRest();
                setIsUsingAutoPick(true);
              }
              setGalleryModalOpen(true);
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              minWidth: 0,
              flex: 1,
              background: 'transparent',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
              {(activeLockedPicks.length > 0
                ? activeLockedPicks.slice(0, 3).map((pickVal, idx) => ({
                    key: `${pickVal}-${idx}`,
                    url: mode === 'upload' ? pickVal : buildLockedAvatarUrl(pickVal),
                    picked: true,
                  }))
                : lockedPageItems.slice(0, 3).map((item) => ({
                    key: item.key,
                    url: item.imageUrl,
                    picked: false,
                  }))
              ).map((thumb, idx) => (
                <div
                  key={thumb.key}
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 7,
                    overflow: 'hidden',
                    background: '#111111',
                    border: thumb.picked
                      ? '1.5px solid #fb3401'
                      : '1px solid var(--hig-separator)',
                    marginLeft: idx === 0 ? 0 : -8,
                    position: 'relative',
                    zIndex: 3 - idx,
                    flexShrink: 0,
                  }}
                >
                  <img
                    src={thumb.url}
                    alt=""
                    loading="lazy"
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                  />
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
              <span
                style={{
                  fontSize: 13,
                  fontWeight: 500,
                  color: 'var(--hig-label)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {lockedCollectionLabel}
              </span>
              <span style={{ fontSize: 11.5, color: '#737373' }}>
                {mode === 'upload' ? 'Collection artwork' : activeStyleDesc.name} ·{' '}
                {activeLockedPicks.length} / {effectiveMintQty}
              </span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              markCardInteractive();
              if (activeLockedPicks.length === 0 && !autoPickDismissed) {
                handleAutoPickRest();
                setIsUsingAutoPick(true);
              }
              setGalleryModalOpen(true);
            }}
            style={{
              height: 32,
              padding: '0 13px',
              borderRadius: 6,
              fontSize: 12,
              fontWeight: 500,
              cursor: 'pointer',
              background: 'var(--hig-fill-tertiary)',
              border: '1px solid var(--hig-separator)',
              color: 'var(--hig-label)',
              flexShrink: 0,
            }}
          >
            {activeLockedPicks.length > 0
              ? 'Edit'
              : effectiveMintQty > 1
                ? `Select ${effectiveMintQty}`
                : 'Select'}
          </button>

          {portalMounted &&
            galleryModalOpen &&
            createPortal(
              <div
                role="dialog"
                aria-modal="true"
                aria-label={lockedCollectionLabel}
                onClick={() => setGalleryModalOpen(false)}
                style={{
                  position: 'fixed',
                  inset: 0,
                  zIndex: 9990,
                  background: 'rgba(0, 0, 0, 0.78)',
                  backdropFilter: 'blur(10px)',
                  WebkitBackdropFilter: 'blur(10px)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: isMobile ? 8 : 24,
                }}
              >
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    width: '100%',
                    maxWidth: 820,
                    maxHeight: isMobile ? '92vh' : '86vh',
                    background: '#0a0a0a',
                    border: '1px solid var(--hig-separator)',
                    borderRadius: 14,
                    boxShadow: '0 24px 72px rgba(0, 0, 0, 0.72)',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                    color: 'var(--hig-label)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: isMobile ? '14px 16px' : '16px 20px',
                      borderBottom: '1px solid var(--hig-separator)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                      <span style={{ fontSize: 14.5, fontWeight: 500, color: 'var(--hig-label)' }}>
                        {lockedCollectionLabel}
                      </span>
                      <span style={{ fontSize: 12, color: '#737373' }}>
                        {mode === 'upload' ? 'Artwork' : activeStyleDesc.name}
                      </span>
                    </div>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 14 }}>
                      <span
                        style={{
                          fontSize: 12,
                          fontVariantNumeric: 'tabular-nums',
                          color:
                            activeLockedPicks.length === effectiveMintQty ? '#f5f5f5' : '#737373',
                        }}
                      >
                        {activeLockedPicks.length} / {effectiveMintQty}
                      </span>
                      <button
                        type="button"
                        onClick={() => setGalleryModalOpen(false)}
                        aria-label="Close"
                        style={{
                          width: 28,
                          height: 28,
                          border: 'none',
                          background: 'transparent',
                          color: '#737373',
                          fontSize: 15,
                          cursor: 'pointer',
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  </div>

                  <div
                    style={{
                      flex: 1,
                      overflowY: 'auto',
                      padding: isMobile ? '14px 16px' : '18px 20px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 12,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                      }}
                    >
                      <span style={{ fontSize: 12, color: '#737373' }}>
                        {isUsingAutoPick && activeLockedPicks.length > 0
                          ? `Auto-picked ${activeLockedPicks.length}`
                          : activeLockedPicks.length === effectiveMintQty
                            ? `${effectiveMintQty} selected`
                            : activeLockedPicks.length > 0
                              ? `Pick ${effectiveMintQty - activeLockedPicks.length} more`
                              : `Pick ${effectiveMintQty}`}
                      </span>
                      {activeLockedPicks.length > 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            markCardInteractive();
                            setSelectedUnitPicks([]);
                            setIsUsingAutoPick(false);
                            onAutoPickDismissedChange?.(true);
                          }}
                          style={{
                            background: 'transparent',
                            border: '1px solid var(--hig-separator)',
                            borderRadius: 6,
                            padding: '4px 10px',
                            color: '#d4d4d4',
                            fontSize: 11.5,
                            fontWeight: 500,
                            cursor: 'pointer',
                          }}
                        >
                          {isUsingAutoPick ? 'Deselect auto-pick' : 'Clear'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            markCardInteractive();
                            handleAutoPickRest();
                            setIsUsingAutoPick(true);
                            onAutoPickDismissedChange?.(false);
                          }}
                          style={{
                            background: 'transparent',
                            border: '1px solid var(--hig-separator)',
                            borderRadius: 6,
                            padding: '4px 10px',
                            color: '#a3a3a3',
                            fontSize: 11.5,
                            fontWeight: 500,
                            cursor: 'pointer',
                          }}
                        >
                          Auto-pick
                        </button>
                      )}
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: isMobile
                          ? 'repeat(3, minmax(0, 1fr))'
                          : 'repeat(5, minmax(0, 1fr))',
                        gap: 10,
                      }}
                    >
                      {lockedPageItems.map((item) => {
                        const pickedIdx = activeLockedPicks.indexOf(item.pickValue);
                        const isSelected = pickedIdx >= 0;
                        const isSlotsFull =
                          effectiveMintQty > 1 &&
                          !isSelected &&
                          activeLockedPicks.length >= effectiveMintQty;
                        return (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => {
                              markCardInteractive();
                              toggleLockedPick(item.pickValue);
                            }}
                            style={{
                              position: 'relative',
                              padding: 0,
                              borderRadius: 10,
                              overflow: 'hidden',
                              background: '#111111',
                              border: isSelected
                                ? '2px solid #fb3401'
                                : '1px solid var(--hig-separator)',
                              cursor: isSlotsFull ? 'not-allowed' : 'pointer',
                              opacity: isSlotsFull ? 0.38 : 1,
                              display: 'block',
                            }}
                          >
                            <div
                              style={{
                                position: 'relative',
                                width: '100%',
                                aspectRatio: '1 / 1',
                                background: '#111111',
                              }}
                            >
                              <img
                                src={item.imageUrl}
                                alt={item.caption}
                                loading="lazy"
                                style={{
                                  width: '100%',
                                  height: '100%',
                                  objectFit: 'cover',
                                  display: 'block',
                                }}
                              />
                              {isSelected && (
                                <span
                                  style={{
                                    position: 'absolute',
                                    top: 6,
                                    right: 6,
                                    minWidth: 20,
                                    height: 20,
                                    padding: '0 5px',
                                    borderRadius: 999,
                                    background: '#fb3401',
                                    color: '#ffffff',
                                    fontSize: 10.5,
                                    fontVariantNumeric: 'tabular-nums',
                                    fontWeight: 600,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                  }}
                                >
                                  {pickedIdx + 1}
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {mode === 'dicebear' && visibleAvatarCount < MAX_LOCKED_AVATARS && (
                      <button
                        type="button"
                        onClick={() =>
                          setVisibleAvatarCount((c) =>
                            Math.min(MAX_LOCKED_AVATARS, c + LOCKED_BATCH_SIZE)
                          )
                        }
                        style={{
                          alignSelf: 'center',
                          background: 'transparent',
                          border: 'none',
                          color: '#737373',
                          padding: '6px 12px',
                          fontSize: 12,
                          fontWeight: 500,
                          cursor: 'pointer',
                        }}
                      >
                        Load more
                      </button>
                    )}
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'flex-end',
                      gap: 8,
                      padding: isMobile ? '12px 16px' : '13px 20px',
                      borderTop: '1px solid var(--hig-separator)',
                      background: '#0a0a0a',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setGalleryModalOpen(false)}
                      style={{
                        height: 34,
                        padding: '0 16px',
                        borderRadius: 6,
                        fontSize: 12.5,
                        fontWeight: 500,
                        background: '#d42b00',
                        border: 'none',
                        color: '#ffffff',
                        cursor: 'pointer',
                      }}
                    >
                      Done
                    </button>
                  </div>
                </div>
              </div>,
              document.body
            )}
        </div>
      ) : (
        <>
      {/* Agentic Neural Header */}
      <div
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: 'linear-gradient(135deg, #ff5c2b, #fb3401)',
                boxShadow: '0 0 12px rgba(251, 52, 1, 0.85)',
                display: 'inline-block',
              }}
            />
            <span
              style={{
                fontSize: 10,
                fontFamily: 'monospace',
                letterSpacing: '0.12em',
                fontWeight: 700,
                color: 'var(--hig-tint)',
                textTransform: 'uppercase',
              }}
            >
              Launchpad Intelligence · DiceBear {DICEBEAR_API_VERSION} Studio
            </span>
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: '2px 7px',
                borderRadius: 999,
                background: 'var(--hig-tint-soft)',
                border: '1px solid var(--hig-tint-border)',
                color: 'var(--hig-tint)',
              }}
            >
              {templateDisplayBadge(effectiveTemplate)}
            </span>
          </div>
          <div style={{ fontSize: 11.5, color: 'rgba(226, 232, 240, 0.78)', lineHeight: 1.38 }}>
            {initialPayload?.agentRecommendationNote ||
              `Explore all ${DICEBEAR_CATEGORIES.length} DiceBear ${DICEBEAR_API_VERSION} categories (${DICEBEAR_STYLES.length} styles · ${ANIMATED_DICEBEAR_STYLES.length} animated) or upload your own NFT collection.`}
          </div>
        </div>

        {/* Mode Switcher: DiceBear 11.x (69) vs Custom Collection Upload */}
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
          <button
            type="button"
            onClick={() => setMode('dicebear')}
            style={{
              borderRadius: 7,
              padding: '5px 10px',
              fontSize: 10.5,
              fontWeight: 700,
              cursor: 'pointer',
              border: mode === 'dicebear' ? '1px solid var(--hig-tint-border)' : '1px solid transparent',
              background:
                mode === 'dicebear'
                  ? 'linear-gradient(135deg, rgba(251, 52, 1, 0.32), rgba(179, 35, 0, 0.26))'
                  : 'transparent',
              color: mode === 'dicebear' ? '#fff1ec' : 'rgba(226,232,240,0.62)',
              transition: 'all 0.16s ease',
            }}
          >
            ✦ DiceBear ({DICEBEAR_STYLES.length})
          </button>
          <button
            type="button"
            onClick={() => setMode('upload')}
            style={{
              borderRadius: 7,
              padding: '5px 10px',
              fontSize: 10.5,
              fontWeight: 700,
              cursor: 'pointer',
              border: mode === 'upload' ? '1px solid var(--hig-tint-border)' : '1px solid transparent',
              background:
                mode === 'upload'
                  ? 'linear-gradient(135deg, rgba(251, 52, 1, 0.32), rgba(179, 35, 0, 0.26))'
                  : 'transparent',
              color: mode === 'upload' ? '#fff1ec' : 'rgba(226,232,240,0.62)',
              transition: 'all 0.16s ease',
            }}
          >
            ⬆ My Picture / URL{uploadedAssets.length > 0 ? ` (${uploadedAssets.length})` : ''}
          </button>
        </div>
      </div>

      {/* MODE 1: DICEBEAR 11.x GENERATIVE STUDIO (7 CATEGORIES -> 69 STYLES -> EDITIONS) */}
      {mode === 'dicebear' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
          {/* Level 1: Category Rail */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <span
                style={{
                  fontSize: 10,
                  fontFamily: 'monospace',
                  letterSpacing: '0.09em',
                  color: 'rgba(203, 213, 225, 0.72)',
                  textTransform: 'uppercase',
                }}
              >
                1 · Select Category ({DICEBEAR_CATEGORIES.length} Categories · {DICEBEAR_STYLES.length} Styles · {ANIMATED_DICEBEAR_STYLES.length} Animated)
              </span>
              <button
                type="button"
                onClick={handleAutoCurate}
                style={{
                  background: 'var(--hig-tint-soft)',
                  border: '1px solid var(--hig-tint-border)',
                  color: 'var(--hig-tint)',
                  borderRadius: 999,
                  padding: '3px 9px',
                  fontSize: 10,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                ✦ Agent Auto-Curate
              </button>
            </div>

            <div
              style={{
                display: 'flex',
                gap: 6,
                overflowX: 'auto',
                paddingBottom: 3,
                scrollbarWidth: 'thin',
              }}
            >
              {/* Smart Pill 1: Agent Picks */}
              <button
                type="button"
                onClick={() => {
                  setStyleSearch('');
                  setActiveCategory('recommended');
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '5px 10px',
                  borderRadius: 10,
                  whiteSpace: 'nowrap',
                  cursor: 'pointer',
                  fontSize: 11,
                  fontWeight: 700,
                  background:
                    !styleSearch && activeCategory === 'recommended'
                      ? 'linear-gradient(135deg, rgba(251, 52, 1, 0.28), rgba(179, 35, 0, 0.24))'
                      : 'rgba(255,255,255,0.04)',
                  border:
                    !styleSearch && activeCategory === 'recommended'
                      ? '1px solid var(--hig-tint-border)'
                      : '1px solid var(--hig-separator)',
                  color: !styleSearch && activeCategory === 'recommended' ? '#fff1ec' : '#cbd5e1',
                  flexShrink: 0,
                }}
              >
                <span>✦</span>
                <span>Agent Picks</span>
                <span
                  style={{
                    fontSize: 9.5,
                    opacity: 0.78,
                    background: 'var(--hig-surface-secondary)',
                    padding: '1px 5px',
                    borderRadius: 999,
                  }}
                >
                  {recommendedStyles.length}
                </span>
              </button>

              {/* Smart Pill 2: Animated (22) */}
              <button
                type="button"
                onClick={() => {
                  setStyleSearch('');
                  setActiveCategory('animated');
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '5px 10px',
                  borderRadius: 10,
                  whiteSpace: 'nowrap',
                  cursor: 'pointer',
                  fontSize: 11,
                  fontWeight: 700,
                  background:
                    !styleSearch && activeCategory === 'animated'
                      ? 'linear-gradient(135deg, rgba(251, 52, 1, 0.3), rgba(179, 35, 0, 0.24))'
                      : 'rgba(255,255,255,0.04)',
                  border:
                    !styleSearch && activeCategory === 'animated'
                      ? '1px solid var(--hig-tint-border)'
                      : '1px solid var(--hig-separator)',
                  color: !styleSearch && activeCategory === 'animated' ? '#fff1ec' : '#cbd5e1',
                  flexShrink: 0,
                }}
              >
                <span>⚡</span>
                <span>Animated</span>
                <span
                  style={{
                    fontSize: 9.5,
                    opacity: 0.78,
                    background: 'var(--hig-surface-secondary)',
                    padding: '1px 5px',
                    borderRadius: 999,
                  }}
                >
                  {ANIMATED_DICEBEAR_STYLES.length}
                </span>
              </button>

              {/* Smart Pill 3: Expressive Faces (29 static face styles with Expression Animator) */}
              <button
                type="button"
                onClick={() => {
                  setStyleSearch('');
                  setActiveCategory('expressive');
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '5px 10px',
                  borderRadius: 10,
                  whiteSpace: 'nowrap',
                  cursor: 'pointer',
                  fontSize: 11,
                  fontWeight: 700,
                  background:
                    !styleSearch && activeCategory === 'expressive'
                      ? 'linear-gradient(135deg, rgba(255, 92, 43, 0.28), rgba(220, 44, 0, 0.26))'
                      : 'rgba(255,255,255,0.04)',
                  border:
                    !styleSearch && activeCategory === 'expressive'
                      ? '1px solid var(--hig-tint-border)'
                      : '1px solid var(--hig-separator)',
                  color: !styleSearch && activeCategory === 'expressive' ? '#fff1ec' : '#cbd5e1',
                  flexShrink: 0,
                }}
              >
                <span>🎭</span>
                <span>Face FX</span>
                <span
                  style={{
                    fontSize: 9.5,
                    opacity: 0.78,
                    background: 'var(--hig-surface-secondary)',
                    padding: '1px 5px',
                    borderRadius: 999,
                  }}
                >
                  {EXPRESSION_SUPPORTED_STYLES_CLIENT.size}
                </span>
              </button>

              {/* All 7 Curated Categories */}
              {DICEBEAR_CATEGORIES.map((cat) => {
                const count = DICEBEAR_STYLES.filter((s) => s.categoryId === cat.id).length;
                const isActive = !styleSearch && activeCategory === cat.id;
                const thumbUrl = buildDiceBearUrlClient({
                  style: cat.coverStyle,
                  seed: `${effectiveSeed}-${cat.id}`,
                  format: 'svg',
                  animated: false,
                  paletteId: getDiceBearStyle(cat.coverStyle).defaultPaletteId,
                });
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      setStyleSearch('');
                      setActiveCategory(cat.id);
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '4px 10px 4px 5px',
                      borderRadius: 10,
                      whiteSpace: 'nowrap',
                      cursor: 'pointer',
                      fontSize: 11,
                      fontWeight: 700,
                      background: isActive ? 'var(--hig-tint-soft)' : 'rgba(255,255,255,0.035)',
                      border: isActive
                        ? '1px solid var(--hig-tint-border)'
                        : '1px solid var(--hig-separator)',
                      color: isActive ? '#ffffff' : 'rgba(226,232,240,0.78)',
                      boxShadow: isActive ? '0 0 14px rgba(251, 52, 1, 0.28)' : 'none',
                      flexShrink: 0,
                      transition: 'all 0.15s ease',
                    }}
                  >
                    <img
                      src={thumbUrl}
                      alt={cat.shortName}
                      loading="lazy"
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: 6,
                        objectFit: 'cover',
                        background: 'rgba(15,23,42,0.7)',
                      }}
                    />
                    <span>{cat.shortName}</span>
                    <span
                      style={{
                        fontSize: 9.5,
                        opacity: 0.72,
                        background: 'var(--hig-surface-secondary)',
                        padding: '1px 5px',
                        borderRadius: 999,
                      }}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            {activeCategoryMeta && !styleSearch && (
              <div style={{ fontSize: 10.5, color: 'rgba(148,163,184,0.88)' }}>
                {activeCategoryMeta.icon}{' '}
                <strong style={{ color: 'var(--hig-label)' }}>{activeCategoryMeta.name}:</strong>{' '}
                {activeCategoryMeta.tagline}
              </div>
            )}
            {activeCategory === 'animated' && !styleSearch && (
              <div style={{ fontSize: 10.5, color: 'rgba(125,211,252,0.9)' }}>
                ⚡ <strong style={{ color: '#e0f2fe' }}>Animated Styles ({ANIMATED_DICEBEAR_STYLES.length}):</strong>{' '}
                Native DiceBear 11.x CSS-animated SVGs that move live on Sui Display V2 &amp; wallets.
              </div>
            )}
            {activeCategory === 'expressive' && !styleSearch && (
              <div style={{ fontSize: 10.5, color: 'rgba(240,171,252,0.92)' }}>
                🎭 <strong style={{ color: '#fae8ff' }}>Expressive Static Faces ({EXPRESSION_SUPPORTED_STYLES_CLIENT.size}):</strong>{' '}
                Pick any static character below, then animate real DiceBear facial expressions (wink, blink, talk, shock → LOL, heart-eyes, or custom frame combos) into a live animated SVG NFT!
              </div>
            )}
          </div>

          {/* Level 2: Instant Search + Styles Grid inside Selected Category */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <span
                style={{
                  fontSize: 10,
                  fontFamily: 'monospace',
                  letterSpacing: '0.09em',
                  color: 'rgba(203, 213, 225, 0.72)',
                  textTransform: 'uppercase',
                }}
              >
                2 ·{' '}
                {styleSearch.trim()
                  ? `Search Matches (${visibleStyles.length} of ${DICEBEAR_STYLES.length})`
                  : activeCategory === 'recommended'
                    ? 'Choose Style · Agent Curated Picks'
                    : activeCategory === 'animated'
                      ? `Choose Animated Style (${visibleStyles.length})`
                      : activeCategory === 'expressive'
                        ? `Choose Static Face to Animate (${visibleStyles.length})`
                        : `Choose Style in ${activeCategoryMeta?.name} (${visibleStyles.length})`}
              </span>

              <div style={{ position: 'relative', minWidth: isMobile ? '100%' : 210 }}>
                <input
                  value={styleSearch}
                  onChange={(e) => setStyleSearch(e.target.value)}
                  placeholder="Search all 69 styles (e.g. voxel, cats, gaze)…"
                  style={{
                    width: '100%',
                    background: 'rgba(5, 8, 16, 0.72)',
                    border: '1px solid var(--hig-separator)',
                    borderRadius: 8,
                    color: 'var(--hig-label)',
                    fontSize: 10.5,
                    padding: '4px 24px 4px 8px',
                    outline: 'none',
                  }}
                />
                {styleSearch && (
                  <button
                    type="button"
                    onClick={() => setStyleSearch('')}
                    title="Clear filter"
                    style={{
                      position: 'absolute',
                      right: 6,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      background: 'transparent',
                      border: 'none',
                      color: 'rgba(203,213,225,0.7)',
                      cursor: 'pointer',
                      fontSize: 10,
                      padding: 0,
                    }}
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>

            {visibleStyles.length > 0 ? (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile
                    ? 'repeat(2, minmax(0, 1fr))'
                    : 'repeat(auto-fill, minmax(160px, 1fr))',
                  gap: 11,
                  maxHeight: 540,
                  overflowY: 'auto',
                  paddingRight: 4,
                }}
              >
                {visibleStyles.map((styleItem) => {
                  const isSelected = selectedStyle === styleItem.slug;
                  const isHover = hoveredStyle === styleItem.slug;
                  const isPick = recommendedSet.has(styleItem.slug);
                  const canExprAnimate = EXPRESSION_SUPPORTED_STYLES_CLIENT.has(styleItem.slug);
                  const stylePreviewUrl =
                    isSelected && hasActiveExpressionAnim
                      ? buildDiceBearExpressionPreviewUrlClient({
                          style: styleItem.slug,
                          seed: `${effectiveSeed}-${styleItem.slug}`,
                          preset: activeExprPreset,
                          customFrames: effectiveCustomFrames,
                          motion: expressionMotion,
                          speed: expressionSpeed,
                          paletteId: activePalette.id,
                          backgroundColor: activePalette.backgroundColor,
                          backgroundFill: activePalette.backgroundFill,
                        })
                      : buildDiceBearUrlClient({
                          style: styleItem.slug,
                          seed: `${effectiveSeed}-${styleItem.slug}`,
                          format,
                          animated: liveMotion && (isSelected || isHover || activeCategory === 'animated'),
                          paletteId: isSelected ? activePalette.id : styleItem.defaultPaletteId,
                        });

                  const selectThisStyle = () => {
                    setSelectedStyle(styleItem.slug);
                    if (
                      paletteId === 'obsidian_violet' ||
                      styleItem.defaultPaletteId === 'clean_pastel'
                    ) {
                      setPaletteId(styleItem.defaultPaletteId);
                    }
                  };

                  return (
                    <div
                      key={styleItem.slug}
                      role="button"
                      tabIndex={0}
                      onClick={selectThisStyle}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          selectThisStyle();
                        }
                      }}
                      onMouseEnter={() => setHoveredStyle(styleItem.slug)}
                      onMouseLeave={() => setHoveredStyle(null)}
                      style={{
                        position: 'relative',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'stretch',
                        textAlign: 'left',
                        padding: 10,
                        borderRadius: 15,
                        cursor: 'pointer',
                        background: isSelected
                          ? 'linear-gradient(155deg, var(--hig-tint-soft), rgba(122, 24, 0, 0.22))'
                          : isHover
                            ? 'rgba(255,255,255,0.065)'
                            : 'rgba(255,255,255,0.028)',
                        border: isSelected
                          ? '1.5px solid rgba(251, 52, 1, 0.85)'
                          : isHover
                            ? '1px solid var(--hig-tint-border)'
                            : '1px solid var(--hig-separator)',
                        boxShadow: isSelected ? '0 0 24px rgba(251, 52, 1, 0.32)' : 'none',
                        transform: isHover ? 'translateY(-2px)' : 'none',
                        transition: 'all 0.18s ease',
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
                          position: 'relative',
                          width: '100%',
                          aspectRatio: '1 / 1',
                          borderRadius: 11,
                          overflow: 'hidden',
                          background: 'rgba(9, 13, 24, 0.72)',
                          border: '1px solid var(--hig-separator)',
                        }}
                      >
                        <img
                          src={stylePreviewUrl}
                          alt={styleItem.name}
                          loading="lazy"
                          style={{
                            width: '100%',
                            height: '100%',
                            objectFit: 'cover',
                            display: 'block',
                          }}
                        />
                        {styleItem.animated ? (
                          <span
                            style={{
                              position: 'absolute',
                              bottom: 6,
                              left: 6,
                              fontSize: 9,
                              fontWeight: 800,
                              padding: '2px 6px',
                              borderRadius: 999,
                              background: 'rgba(33, 6, 0, 0.9)',
                              border: '1px solid var(--hig-tint-border)',
                              color: 'var(--hig-tint)',
                              backdropFilter: 'blur(6px)',
                            }}
                          >
                            ⚡ ANIM
                          </span>
                        ) : canExprAnimate ? (
                          <span
                            style={{
                              position: 'absolute',
                              bottom: 6,
                              left: 6,
                              fontSize: 9,
                              fontWeight: 800,
                              padding: '2px 6px',
                              borderRadius: 999,
                              background: 'rgba(61, 12, 0, 0.88)',
                              border: '1px solid rgba(255, 141, 105, 0.56)',
                              color: 'var(--hig-tint)',
                              backdropFilter: 'blur(6px)',
                            }}
                          >
                            🎭 EXPR
                          </span>
                        ) : null}
                        {isPick && (
                          <span
                            style={{
                              position: 'absolute',
                              top: 6,
                              left: 6,
                              fontSize: 9,
                              fontWeight: 800,
                              padding: '2px 6px',
                              borderRadius: 999,
                              background: 'rgba(33, 6, 0, 0.88)',
                              border: '1px solid rgba(255, 92, 43, 0.6)',
                              color: 'var(--hig-tint)',
                              backdropFilter: 'blur(6px)',
                            }}
                          >
                            ✦ PICK
                          </span>
                        )}
                        {isSelected && (
                          <span
                            style={{
                              position: 'absolute',
                              top: 6,
                              right: 6,
                              width: 22,
                              height: 22,
                              borderRadius: '50%',
                              background: 'linear-gradient(135deg, #fb3401, #dc2c00)',
                              color: 'var(--hig-label)',
                              fontSize: 11,
                              fontWeight: 900,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              boxShadow: '0 2px 10px var(--hig-surface-secondary)',
                            }}
                          >
                            ✓
                          </span>
                        )}
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                        }}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 12.5,
                              fontWeight: 800,
                              color: isSelected ? '#ffffff' : '#f1f5f9',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {styleItem.name}
                          </div>
                          <div
                            style={{
                              fontSize: 9.5,
                              color: 'rgba(148,163,184,0.86)',
                              lineHeight: 1.25,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {styleItem.creator} · {styleItem.license}
                          </div>
                        </div>

                        <button
                          type="button"
                          title={`View ${styleItem.name} avatars`}
                          onClick={(e) => {
                            e.stopPropagation();
                            selectThisStyle();
                            setDeckOpen(true);
                          }}
                          style={{
                            flexShrink: 0,
                            padding: '4px 9px',
                            borderRadius: 8,
                            fontSize: 10.5,
                            fontWeight: 800,
                            cursor: 'pointer',
                            background: isSelected
                              ? '#d42b00'
                              : 'rgba(255,255,255,0.08)',
                            border: isSelected
                              ? '1px solid #d42b00'
                              : '1px solid var(--hig-separator)',
                            color: '#ffffff',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          👁 View
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div
                style={{
                  textAlign: 'center',
                  padding: '16px 10px',
                  fontSize: 11,
                  color: 'rgba(148,163,184,0.85)',
                }}
              >
                No styles matched &ldquo;{styleSearch}&rdquo;. Try &ldquo;voxel&rdquo;, &ldquo;cats&rdquo;, &ldquo;glass&rdquo;, &ldquo;planets&rdquo;, or &ldquo;animated&rdquo;.
              </div>
            )}
          </div>

          {/* Slim Selected Style Bar (NO inline avatar strip below — full-screen 3D Deck opens via View) */}
          <div
            style={{
              background: 'rgba(5, 8, 16, 0.56)',
              border: '1px solid var(--hig-separator)',
              borderRadius: 11,
              padding: '8px 10px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11, fontWeight: 800, color: '#e9d5ff' }}>
                Selected: {activeStyleDesc.name}
              </span>
              {hasActiveExpressionAnim && (
                <span
                  style={{
                    fontSize: 9.5,
                    fontWeight: 800,
                    padding: '2px 7px',
                    borderRadius: 999,
                    background: 'rgba(217,70,239,0.2)',
                    border: '1px solid rgba(232,121,249,0.52)',
                    color: '#f5d0fe',
                  }}
                >
                  🎭{' '}
                  {useCustomFrames
                    ? `Custom ${customFrames.length}-Frame FX`
                    : EXPRESSION_ANIMATION_PRESETS_CLIENT.find((p) => p.id === activeExprPreset)
                        ?.name || 'Face FX'}
                </span>
              )}
              {activePickedSeeds.length > 0 && (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 9.5,
                    fontWeight: 800,
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: 'var(--hig-green-soft)',
                    border: '1px solid var(--hig-green-border)',
                    color: 'var(--hig-green)',
                  }}
                >
                  <span>
                    ✓ {activePickedSeeds.length}/{effectiveMintQty} Unit Avatar
                    {activePickedSeeds.length > 1 ? 's' : ''} Picked
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedUnitPicks([])}
                    title="Reset per-unit picks"
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: 'var(--hig-red)',
                      cursor: 'pointer',
                      fontSize: 10,
                      padding: 0,
                    }}
                  >
                    ✕
                  </button>
                </span>
              )}
            </div>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                {DICEBEAR_PALETTES.map((pal) => {
                  const active = pal.id === activePalette.id;
                  return (
                    <button
                      key={pal.id}
                      type="button"
                      title={pal.label}
                      onClick={() => setPaletteId(pal.id)}
                      style={{
                        width: 17,
                        height: 17,
                        borderRadius: '50%',
                        background: pal.swatchCss,
                        border: active
                          ? '2px solid #fff1ec'
                          : '1px solid var(--hig-separator)',
                        boxShadow: active ? '0 0 8px rgba(251, 52, 1, 0.78)' : 'none',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    />
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setDeckOpen(true)}
                style={{
                  padding: '5px 11px',
                  borderRadius: 9,
                  fontSize: 10.5,
                  fontWeight: 800,
                  cursor: 'pointer',
                  background: '#d42b00',
                  border: '1px solid #d42b00',
                  color: '#ffffff',
                }}
              >
                👁{' '}
                {effectiveMintQty > 1
                  ? activePickedSeeds.length > 0
                    ? `Picked ${activePickedSeeds.length}/${effectiveMintQty} Pictures (Edit)`
                    : `Pick All ${effectiveMintQty} NFT Pictures`
                  : 'View & Pick Avatars'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODE 2: CUSTOM USER NFT IMAGE / COLLECTION UPLOADER */}
      {mode === 'upload' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void handleUploadFiles(e.target.files);
              }
            }}
          />

          <div
            role="button"
            tabIndex={0}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              if (e.dataTransfer.files?.length) {
                void handleUploadFiles(e.dataTransfer.files);
              }
            }}
            style={{
              borderRadius: 14,
              border: dragActive
                ? '1.5px dashed rgba(251, 52, 1, 0.9)'
                : '1.5px dashed rgba(251, 52, 1, 0.42)',
              background: dragActive
                ? 'var(--hig-tint-soft)'
                : 'rgba(255, 255, 255, 0.025)',
              padding: '18px 14px',
              textAlign: 'center',
              cursor: uploading ? 'wait' : 'pointer',
              transition: 'all 0.16s ease',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <div style={{ fontSize: 22 }}>{uploading ? '⏳' : '🖼️'}</div>
            <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--hig-label)' }}>
              {uploading
                ? uploadProgressText || 'Hosting your NFT collection artwork…'
                : 'Drop a Single NFT Image or Full Collection Batch'}
            </div>
            <div style={{ fontSize: 10.5, color: 'rgba(148,163,184,0.88)' }}>
              PNG, JPG, WEBP, GIF, or sanitized SVG · Up to 20 files (5 MB each) · Hosted on HTTPS for Sui Display V2
            </div>
            <span
              style={{
                marginTop: 4,
                fontSize: 10.5,
                fontWeight: 700,
                padding: '4px 12px',
                borderRadius: 999,
                background: 'var(--hig-tint-soft)',
                border: '1px solid var(--hig-tint-border)',
                color: 'var(--hig-tint)',
              }}
            >
              {uploadedAssets.length > 0 ? '+ Add More Images' : 'Browse Images / Collection'}
            </span>
          </div>

          {/* Direct Public Image URL Input (IPFS / Arweave / Company CDN) */}
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="url"
              value={imageUrlInput}
              onChange={(e) => setImageUrlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddExternalImageUrl();
                }
              }}
              placeholder="Or paste an image URL (https://..., ipfs://..., ar://...)"
              style={{
                flex: 1,
                minWidth: 200,
                background: 'rgba(10, 10, 10, 0.92)',
                border: '1px solid var(--hig-separator)',
                borderRadius: 8,
                color: 'var(--hig-label)',
                fontSize: 11,
                padding: '7px 10px',
                outline: 'none',
              }}
            />
            <button
              type="button"
              onClick={handleAddExternalImageUrl}
              disabled={!imageUrlInput.trim()}
              style={{
                background: imageUrlInput.trim() ? '#d42b00' : 'rgba(255, 255, 255, 0.05)',
                border: imageUrlInput.trim()
                  ? '1px solid #d42b00'
                  : '1px solid var(--hig-separator)',
                color: imageUrlInput.trim() ? '#ffffff' : 'rgba(255, 255, 255, 0.4)',
                borderRadius: 8,
                padding: '7px 11px',
                fontSize: 10.5,
                fontWeight: 700,
                cursor: imageUrlInput.trim() ? 'pointer' : 'not-allowed',
                whiteSpace: 'nowrap',
              }}
            >
              + Add Image URL
            </button>
          </div>

          {uploadError && (
            <div
              style={{
                fontSize: 11,
                color: 'var(--hig-red)',
                background: 'rgba(239, 68, 68, 0.12)',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                borderRadius: 8,
                padding: '6px 10px',
              }}
            >
              {uploadError}
            </div>
          )}

          {uploadedAssets.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: 10.5,
                  color: 'var(--hig-label-secondary)',
                }}
              >
                <span>
                  <strong style={{ color: 'var(--hig-green)' }}>✓ {uploadedAssets.length} hosted</strong> · Mapped 1:1 to minted editions (#1–#{uploadedAssets.length})
                  {activePickedUploadUrls.length > 0 && (
                    <strong style={{ color: 'var(--hig-tint)', marginLeft: 6 }}>
                      · {activePickedUploadUrls.length}/{effectiveMintQty} Unit Picked
                    </strong>
                  )}
                </span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => setDeckOpen(true)}
                    style={{
                      background: 'var(--hig-tint-soft)',
                      border: '1px solid var(--hig-tint-border)',
                      color: '#fff1ec',
                      borderRadius: 7,
                      padding: '3px 9px',
                      fontSize: 10,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    👁 View &amp; Pick Per Unit
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setUploadedAssets([]);
                      setSelectedUnitPicks([]);
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: 'var(--hig-red)',
                      fontSize: 10.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Clear All
                  </button>
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(92px, 1fr))',
                  gap: 8,
                }}
              >
                {uploadedAssets.map((asset, idx) => (
                  <div
                    key={asset.id}
                    style={{
                      position: 'relative',
                      borderRadius: 10,
                      overflow: 'hidden',
                      border: '1px solid var(--hig-green-border)',
                      background: 'rgba(9, 13, 24, 0.8)',
                      display: 'flex',
                      flexDirection: 'column',
                    }}
                  >
                    <div style={{ position: 'relative', aspectRatio: '1 / 1', width: '100%' }}>
                      <img
                        src={asset.url}
                        alt={asset.filename}
                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                      />
                      <span
                        style={{
                          position: 'absolute',
                          top: 4,
                          left: 4,
                          fontSize: 9,
                          fontFamily: 'monospace',
                          fontWeight: 800,
                          padding: '1px 5px',
                          borderRadius: 5,
                          background: 'rgba(5, 8, 16, 0.85)',
                          color: 'var(--hig-green)',
                        }}
                      >
                        #{idx + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeUploadedAsset(idx)}
                        title="Remove image"
                        style={{
                          position: 'absolute',
                          top: 4,
                          right: 4,
                          width: 18,
                          height: 18,
                          borderRadius: '50%',
                          border: 'none',
                          background: 'var(--hig-surface)',
                          color: 'var(--hig-red)',
                          fontSize: 10,
                          fontWeight: 800,
                          cursor: 'pointer',
                        }}
                      >
                        ✕
                      </button>
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '3px 5px',
                        gap: 4,
                        fontSize: 9,
                        color: 'rgba(203,213,225,0.8)',
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {asset.filename}
                      </span>
                      {uploadedAssets.length > 1 && (
                        <span style={{ display: 'inline-flex', gap: 2, flexShrink: 0 }}>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveUploadedAsset(idx, -1)}
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: idx === 0 ? 'rgba(255,255,255,0.2)' : '#e2e8f0',
                              cursor: idx === 0 ? 'default' : 'pointer',
                              padding: 0,
                              fontSize: 10,
                            }}
                          >
                            ◀
                          </button>
                          <button
                            type="button"
                            disabled={idx === uploadedAssets.length - 1}
                            onClick={() => moveUploadedAsset(idx, 1)}
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: idx === uploadedAssets.length - 1 ? 'rgba(255,255,255,0.2)' : '#e2e8f0',
                              cursor: idx === uploadedAssets.length - 1 ? 'default' : 'pointer',
                              padding: 0,
                              fontSize: 10,
                            }}
                          >
                            ▶
                          </button>
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
        </>
      )}

      {/* Optional Organization / Company / Startup / DAO / Project Website URL */}
      {shouldShowProjectUrl && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            paddingTop: 8,
            borderTop: '1px solid var(--hig-separator)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <label
              style={{
                fontSize: 10,
                fontFamily: 'monospace',
                letterSpacing: '0.09em',
                color: 'rgba(226, 232, 240, 0.78)',
                textTransform: 'uppercase',
              }}
            >
              Project / Organization Link (Optional)
            </label>
            {normalizedProjectUrl && (
              <span style={{ fontSize: 10, color: '#ffa88c', fontFamily: 'monospace' }}>
                ✓ {formatProjectUrlHost(normalizedProjectUrl)}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              type="url"
              value={projectUrlInput}
              onChange={(e) => setProjectUrlInput(e.target.value)}
              placeholder="https://yourproject.xyz (for companies, startups, DAOs & projects)"
              style={{
                flex: 1,
                background: 'rgba(10, 10, 10, 0.92)',
                border: projectUrlHasInvalidDraft
                  ? '1px solid rgba(251, 52, 1, 0.72)'
                  : normalizedProjectUrl
                    ? '1px solid var(--hig-tint-border)'
                    : '1px solid var(--hig-separator)',
                borderRadius: 8,
                color: 'var(--hig-label)',
                fontSize: 11,
                padding: '7px 10px',
                outline: 'none',
              }}
            />
            {projectUrlInput && (
              <button
                type="button"
                onClick={() => setProjectUrlInput('')}
                title="Clear custom link (revert to iWallet default)"
                style={{
                  background: 'var(--hig-surface-secondary)',
                  border: '1px solid var(--hig-separator)',
                  color: 'rgba(226,232,240,0.75)',
                  borderRadius: 8,
                  padding: '6px 9px',
                  fontSize: 10.5,
                  cursor: 'pointer',
                }}
              >
                Clear
              </button>
            )}
          </div>
          <div
            style={{
              fontSize: 10,
              color: projectUrlHasInvalidDraft ? '#ffa88c' : 'rgba(148, 163, 184, 0.78)',
            }}
          >
            {projectUrlHasInvalidDraft
              ? 'Enter a public domain or HTTPS URL (e.g. https://acme.xyz or mydao.org).'
              : 'Stamped on-chain in Sui Display V2 (project_url & link). Leave blank to default to iWallet.'}
          </div>
        </div>
      )}

      {/* Silent Autonomous Sync Indicator (Chat / Voice Stage only — no manual Launch/Mint buttons) */}
      {variant === 'inline' && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            paddingTop: 8,
            borderTop: '1px solid var(--hig-separator)',
            fontSize: 10.5,
            color: 'rgba(203, 213, 225, 0.78)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span
              aria-hidden="true"
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background:
                  mode === 'upload' && uploadedAssets.length === 0 ? '#ff5c2b' : '#34d399',
                boxShadow:
                  mode === 'upload' && uploadedAssets.length === 0
                    ? '0 0 8px rgba(251, 52, 1, 0.75)'
                    : '0 0 8px rgba(52, 211, 153, 0.75)',
                flexShrink: 0,
              }}
            />
            {mode === 'upload' ? (
              uploadedAssets.length > 0 ? (
                <span>
                  <strong style={{ color: 'var(--hig-green)' }}>
                    {uploadedAssets.length} custom image{uploadedAssets.length > 1 ? 's' : ''} synced
                  </strong>{' '}
                  with your agent
                </span>
              ) : (
                <span style={{ color: 'var(--hig-tint)' }}>
                  Upload an image or paste an image URL above — it syncs straight to your agent
                </span>
              )
            ) : (
              <span>
                <strong style={{ color: 'var(--hig-tint)' }}>{activeStyleDesc.name}</strong>{' '}
                <span style={{ color: 'rgba(148, 163, 184, 0.85)' }}>
                  ({format.toUpperCase()}
                  {hasActiveExpressionAnim
                    ? useCustomFrames
                      ? ' · 🎭 Custom Face FX'
                      : ` · 🎭 ${
                          EXPRESSION_ANIMATION_PRESETS_CLIENT.find(
                            (p) => p.id === activeExprPreset
                          )?.name || 'Face FX'
                        }`
                    : activeStyleDesc.animated && format === 'svg' && liveMotion
                      ? ' · Animated'
                      : ''}
                  )
                </span>{' '}
                synced with your agent
              </span>
            )}
            {normalizedProjectUrl && (
              <span style={{ color: '#ffa88c', fontFamily: 'monospace', fontSize: 10 }}>
                · 🔗 {formatProjectUrlHost(normalizedProjectUrl)}
              </span>
            )}
          </span>
          <span style={{ fontSize: 10, color: 'rgba(148, 163, 184, 0.75)' }}>
            Tell your agent whenever you&apos;re ready to{' '}
            {initialPayload?.intent === 'mint' ? 'mint' : 'proceed'}
          </span>
        </div>
      )}

      {/* Full-Screen 3D Vertical Stacked Avatar Deck Viewer & Per-Unit Picker */}
      <NftAvatarDeckModal
        open={deckOpen}
        onClose={() => setDeckOpen(false)}
        mode={mode}
        styleSlug={selectedStyle}
        collectionName={
          isLockedCollection
            ? lockedCollectionLabel
            : propCollectionName || initialPayload?.collectionName
        }
        seedPrefix={seedPrefix}
        onSeedPrefixChange={(val) => {
          setSeedPrefix(val);
          setSeedNonce(0);
        }}
        paletteId={paletteId}
        onPaletteIdChange={setPaletteId}
        format={format}
        onFormatChange={setFormat}
        liveMotion={liveMotion}
        onLiveMotionChange={setLiveMotion}
        expressionPreset={activeExprPreset}
        onExpressionPresetChange={setExpressionPreset}
        expressionMotion={expressionMotion}
        onExpressionMotionChange={setExpressionMotion}
        expressionSpeed={expressionSpeed}
        onExpressionSpeedChange={setExpressionSpeed}
        useCustomFrames={useCustomFrames}
        onUseCustomFramesChange={setUseCustomFrames}
        customFrames={customFrames}
        onCustomFramesChange={setCustomFrames}
        uploadedAssets={uploadedAssets}
        mintQuantity={effectiveMintQty}
        onMintQuantityChange={(qty) => {
          setLocalMintQty(qty);
          onMintQuantityChange?.(qty);
        }}
        selectedUnitPicks={selectedUnitPicks}
        onSelectedUnitPicksChange={setSelectedUnitPicks}
        headerContextLabel={
          headerContextLabel ||
          (isLockedCollection ? `Minting from ${lockedCollectionLabel}` : undefined)
        }
        readOnlyStyle={isLockedCollection}
        startEdition={isLockedCollection ? lockedStartEdition : 1}
        customBackgroundColor={isLockedCollection ? initialPayload?.backgroundColor : undefined}
        isMobile={isMobile}
      />
    </div>
  );
}
