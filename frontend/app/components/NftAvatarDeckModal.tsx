'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import NftAvatar3DCanvas from './NftAvatar3DCanvas';
import {
  buildDiceBearExpressionPreviewUrlClient,
  buildDiceBearUrlClient,
  getDiceBearPalette,
  getDiceBearStyle,
  sanitizeSeedClient,
  supportsFaceExpressionAnimationClient,
  type DiceBearFormat,
  type DiceBearStyleSlug,
  type ExpressionAnimationPresetId,
  type ExpressionMotionMode,
  type UploadedArtAssetClient,
} from '../lib/dicebearCatalog';

export interface AvatarDeckCardItem {
  id: string;
  index: number;
  title: string;
  subtitle: string;
  seed: string;
  imageUrl: string;
  isUploaded?: boolean;
}

export interface NftAvatarDeckModalProps {
  open: boolean;
  onClose: () => void;
  mode: 'dicebear' | 'upload';
  /** Active DiceBear style when `mode === 'dicebear'`. */
  styleSlug: DiceBearStyleSlug;
  collectionName?: string;
  seedPrefix: string;
  onSeedPrefixChange?: (seed: string) => void;
  paletteId: string;
  onPaletteIdChange?: (paletteId: string) => void;
  format: DiceBearFormat;
  onFormatChange?: (fmt: DiceBearFormat) => void;
  liveMotion: boolean;
  onLiveMotionChange?: (val: boolean) => void;
  /** Optional Face Expression Animator state synced with parent Art Studio. */
  expressionPreset?: ExpressionAnimationPresetId | null;
  onExpressionPresetChange?: (preset: ExpressionAnimationPresetId | null) => void;
  expressionMotion?: ExpressionMotionMode;
  onExpressionMotionChange?: (motion: ExpressionMotionMode) => void;
  expressionSpeed?: number;
  onExpressionSpeedChange?: (speed: number) => void;
  useCustomFrames?: boolean;
  onUseCustomFramesChange?: (useCustom: boolean) => void;
  customFrames?: Array<Record<string, string>>;
  onCustomFramesChange?: (frames: Array<Record<string, string>>) => void;
  /** Uploaded images when `mode === 'upload'`. */
  uploadedAssets?: UploadedArtAssetClient[];
  /** Target number of NFT units the user is minting (1–10). */
  mintQuantity?: number;
  onMintQuantityChange?: (qty: number) => void;
  /** Current per-unit selected seeds (DiceBear mode) or URLs (upload mode). */
  selectedUnitPicks: Array<string | null>;
  onSelectedUnitPicksChange: (picks: Array<string | null>) => void;
  /** Optional label explaining context, e.g. "Minting from Cosmic Cats" or "Collection Preview". */
  headerContextLabel?: string;
  /** When true, hides shuffle/edit controls (e.g. picking avatars from another creator's fixed collection). */
  readOnlyStyle?: boolean;
  /** Starting edition number for generated DiceBear seeds (defaults to 1; set to minted_count + 1 for existing collections). */
  startEdition?: number;
  /** Exact collection background hex/gradient override when minting from a locked collection. */
  customBackgroundColor?: string;
  isMobile?: boolean;
}

const AMBIENT_GLOW_TINTS = [
  'rgba(245, 198, 134, 0.42)',
  'rgba(236, 72, 153, 0.34)',
  'rgba(56, 189, 248, 0.36)',
  'rgba(132, 204, 22, 0.32)',
  'rgba(168, 85, 247, 0.34)',
  'rgba(251, 146, 60, 0.36)',
];

export default function NftAvatarDeckModal({
  open,
  onClose,
  mode,
  styleSlug,
  collectionName,
  seedPrefix,
  paletteId,
  format,
  liveMotion,
  expressionPreset = null,
  expressionMotion = 'still',
  expressionSpeed = 1,
  useCustomFrames = false,
  customFrames = [],
  uploadedAssets = [],
  mintQuantity = 1,
  selectedUnitPicks,
  onSelectedUnitPicksChange,
  readOnlyStyle = false,
  startEdition = 1,
  customBackgroundColor,
  isMobile = false,
}: NftAvatarDeckModalProps) {
  const [mounted, setMounted] = useState(false);
  const [deckCount, setDeckCount] = useState(24);
  const [batchNonce, setBatchNonce] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [activeUnitSlot, setActiveUnitSlot] = useState(0);
  const [dragOffsetPx, setDragOffsetPx] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const wheelLockUntilRef = useRef<number>(0);
  const dragStartXRef = useRef<number | null>(null);
  const dragMovedRef = useRef<boolean>(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const clampedQty = Math.max(1, Math.min(10, Math.floor(Number(mintQuantity) || 1)));

  useEffect(() => {
    if (activeUnitSlot >= clampedQty) {
      setActiveUnitSlot(Math.max(0, clampedQty - 1));
    }
  }, [clampedQty, activeUnitSlot]);

  useEffect(() => {
    if (open) {
      setActiveIndex(0);
      setDragOffsetPx(0);
      setIsDragging(false);
      const firstEmpty = Array.from({ length: clampedQty }, (_, i) => i).find(
        (i) => !selectedUnitPicks[i]
      );
      setActiveUnitSlot(firstEmpty !== undefined ? firstEmpty : 0);
    }
  }, [open, styleSlug]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  const styleDesc = useMemo(() => getDiceBearStyle(styleSlug), [styleSlug]);
  const activePalette = useMemo(() => getDiceBearPalette(paletteId), [paletteId]);
  const styleSupportsExpr = useMemo(
    () => mode === 'dicebear' && supportsFaceExpressionAnimationClient(styleSlug),
    [mode, styleSlug]
  );

  const effectiveCustomFrames = useMemo(
    () => (useCustomFrames && customFrames.length >= 2 ? customFrames : undefined),
    [useCustomFrames, customFrames]
  );

  const hasActiveExpressionAnim =
    styleSupportsExpr &&
    format === 'svg' &&
    Boolean(expressionPreset || effectiveCustomFrames);

  const cleanPrefix = useMemo(() => {
    const base = sanitizeSeedClient(seedPrefix || collectionName || styleDesc.sampleSeed, 'iwallet');
    return batchNonce > 0 ? `${base}-s${batchNonce}` : base;
  }, [seedPrefix, collectionName, styleDesc.sampleSeed, batchNonce]);

  const buildImageUrlForSeed = useCallback(
    (seed: string, animateThisCard: boolean): string => {
      const effectiveBg = customBackgroundColor?.trim() || activePalette.backgroundColor;
      if (hasActiveExpressionAnim) {
        return buildDiceBearExpressionPreviewUrlClient({
          style: styleSlug,
          seed,
          preset: expressionPreset,
          customFrames: effectiveCustomFrames,
          motion: expressionMotion,
          speed: expressionSpeed,
          paletteId: activePalette.id,
          backgroundColor: effectiveBg,
          backgroundFill: activePalette.backgroundFill,
        });
      }
      return buildDiceBearUrlClient({
        style: styleSlug,
        seed,
        format,
        animated: liveMotion && animateThisCard,
        paletteId: activePalette.id,
        backgroundColor: effectiveBg,
        backgroundFill: activePalette.backgroundFill,
      });
    },
    [
      hasActiveExpressionAnim,
      styleSlug,
      expressionPreset,
      effectiveCustomFrames,
      expressionMotion,
      expressionSpeed,
      activePalette,
      customBackgroundColor,
      format,
      liveMotion,
    ]
  );

  const deckItems = useMemo<AvatarDeckCardItem[]>(() => {
    if (mode === 'upload') {
      return uploadedAssets.map((asset, i) => ({
        id: asset.url,
        index: i,
        title: `${collectionName?.trim() || 'Artwork'} #${String(i + 1).padStart(2, '0')}`,
        subtitle: asset.filename,
        seed: asset.url,
        imageUrl: asset.url,
        isUploaded: true,
      }));
    }
    const labelBase = styleDesc.name;
    const baseEdition = Math.max(1, Math.floor(Number(startEdition) || 1));
    return Array.from({ length: deckCount }, (_, i) => {
      const editionNum = baseEdition + i;
      const seed = `${cleanPrefix}-ed-${editionNum}`;
      return {
        id: seed,
        index: i,
        title: `${labelBase} #${String(editionNum).padStart(2, '0')}`,
        subtitle: seed,
        seed,
        imageUrl: buildImageUrlForSeed(seed, true),
        isUploaded: false,
      };
    });
  }, [
    mode,
    uploadedAssets,
    collectionName,
    styleDesc.name,
    startEdition,
    deckCount,
    cleanPrefix,
    buildImageUrlForSeed,
  ]);

  const safeActiveIndex = Math.max(0, Math.min(deckItems.length - 1, activeIndex));
  const currentCard = deckItems[safeActiveIndex] || null;

  const normalizedPicks = useMemo(
    () => Array.from({ length: clampedQty }, (_, i) => selectedUnitPicks[i] ?? null),
    [selectedUnitPicks, clampedQty]
  );

  const filledCount = useMemo(
    () => normalizedPicks.filter(Boolean).length,
    [normalizedPicks]
  );

  const assignedUnitsForItem = useCallback(
    (itemKey: string): number[] => {
      const units: number[] = [];
      normalizedPicks.forEach((p, idx) => {
        if (p === itemKey) units.push(idx);
      });
      return units;
    },
    [normalizedPicks]
  );

  const toggleCardSelection = useCallback(
    (itemKey: string) => {
      const next = [...normalizedPicks];
      const target = Math.max(0, Math.min(clampedQty - 1, activeUnitSlot));

      // If this card is already assigned to the active unit slot, deselect it
      if (next[target] === itemKey) {
        next[target] = null;
        onSelectedUnitPicksChange(next);
        return;
      }

      // If single-unit mint and already selected, toggle off cleanly
      const existingSlot = next.indexOf(itemKey);
      if (clampedQty === 1 && existingSlot === 0) {
        next[0] = null;
        onSelectedUnitPicksChange(next);
        return;
      }

      next[target] = itemKey;
      onSelectedUnitPicksChange(next);

      // Advance to the next unfilled slot for effortless multi-unit selection
      const nextEmpty = next.findIndex((v, idx) => idx > target && !v);
      if (nextEmpty !== -1) {
        setActiveUnitSlot(nextEmpty);
      } else {
        const anyEmpty = next.findIndex((v) => !v);
        if (anyEmpty !== -1) setActiveUnitSlot(anyEmpty);
      }
    },
    [normalizedPicks, clampedQty, activeUnitSlot, onSelectedUnitPicksChange]
  );

  const stepCard = useCallback(
    (delta: number) => {
      setActiveIndex((prev) => {
        const maxIdx = Math.max(0, deckItems.length - 1);
        const next = Math.max(0, Math.min(maxIdx, prev + delta));
        if (mode === 'dicebear' && next >= deckCount - 4 && deckCount < 120) {
          setDeckCount((c) => Math.min(120, c + 12));
        }
        return next;
      });
    },
    [deckItems.length, mode, deckCount]
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        stepCard(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        stepCard(-1);
      } else if ((e.key === 'Enter' || e.key === ' ') && currentCard) {
        e.preventDefault();
        toggleCardSelection(currentCard.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, stepCard, currentCard, toggleCardSelection]);

  const handleStageWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const primaryDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (Math.abs(primaryDelta) < 8) return;
      e.preventDefault();
      const now = Date.now();
      if (now < wheelLockUntilRef.current) return;
      wheelLockUntilRef.current = now + 220;
      stepCard(primaryDelta > 0 ? 1 : -1);
    },
    [stepCard]
  );

  const handleStagePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT') return;
    dragStartXRef.current = e.clientX;
    dragMovedRef.current = false;
    setIsDragging(true);
    setDragOffsetPx(0);
  }, []);

  const handleStagePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartXRef.current === null) return;
    const dx = e.clientX - dragStartXRef.current;
    if (Math.abs(dx) > 6) {
      dragMovedRef.current = true;
    }
    setDragOffsetPx(Math.max(-180, Math.min(180, dx)));
  }, []);

  const finishDrag = useCallback(() => {
    if (dragStartXRef.current === null) return;
    const finalDx = dragOffsetPx;
    dragStartXRef.current = null;
    setIsDragging(false);
    setDragOffsetPx(0);
    if (finalDx <= -48) {
      stepCard(1);
    } else if (finalDx >= 48) {
      stepCard(-1);
    }
  }, [dragOffsetPx, stepCard]);

  if (!open || !mounted || typeof document === 'undefined') return null;

  const cardWidth = isMobile ? 236 : 292;
  const cardHeight = isMobile ? 286 : 352;
  const cardStepX = isMobile ? 248 : 316;

  const visibleIndices: number[] = [];
  for (
    let i = Math.max(0, safeActiveIndex - 2);
    i <= Math.min(deckItems.length - 1, safeActiveIndex + 2);
    i += 1
  ) {
    visibleIndices.push(i);
  }

  const ambientGlow = AMBIENT_GLOW_TINTS[safeActiveIndex % AMBIENT_GLOW_TINTS.length]!;
  const currentAssignedUnits = currentCard ? assignedUnitsForItem(currentCard.id) : [];
  const headerCenterLabel =
    mode === 'upload'
      ? (collectionName?.trim() || 'UPLOADED').toUpperCase()
      : styleDesc.name.toUpperCase();

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      data-nft-deck-modal="true"
      aria-label={`${styleDesc.name} avatar gallery`}
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: isMobile ? 12 : 28,
        background: 'rgba(0, 0, 0, 0.44)',
        backdropFilter: 'blur(20px) saturate(160%)',
        WebkitBackdropFilter: 'blur(20px) saturate(160%)',
        userSelect: 'none',
      }}
    >
      {/* Centered Minimal Gallery Modal */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'relative',
          width: isMobile ? '94vw' : 'min(820px, 90vw)',
          height: isMobile ? 'min(640px, 86vh)' : 'min(660px, 86vh)',
          borderRadius: isMobile ? 24 : 28,
          background: 'var(--hig-surface)',
          border: '1px solid var(--hig-separator)',
          boxShadow: 'var(--hig-shadow-sheet)',
          color: 'var(--hig-label)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
        }}
      >
        {/* Subtle ambient color bloom behind the centered card */}
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            width: isMobile ? 340 : 460,
            height: isMobile ? 340 : 460,
            transform: 'translate(-50%, -48%)',
            borderRadius: '50%',
            background: `radial-gradient(circle, ${ambientGlow} 0%, transparent 70%)`,
            opacity: 0.55,
            filter: 'blur(36px)',
            pointerEvents: 'none',
            transition: 'background 520ms ease',
          }}
        />

        {/* Minimal Top Header: ←  |  STYLE  |  SELECTED */}
        <div
          style={{
            position: 'relative',
            zIndex: 30,
            display: 'grid',
            gridTemplateColumns: '1fr auto 1fr',
            alignItems: 'center',
            padding: isMobile ? '16px 16px 8px' : '20px 24px 8px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close avatar modal"
              style={{
                width: 40,
                height: 40,
                borderRadius: '50%',
                border: '1px solid var(--hig-separator)',
                background: 'var(--hig-fill-tertiary)',
                color: 'var(--hig-label)',
                fontSize: 18,
                lineHeight: 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                boxShadow: 'var(--hig-shadow-sm)',
                transition: 'transform 160ms ease, background 160ms ease',
              }}
            >
              ←
            </button>
          </div>

          <span
            style={{
              fontSize: 10.5,
              fontWeight: 600,
              letterSpacing: '0.18em',
              color: 'var(--hig-label-secondary)',
              textTransform: 'uppercase',
              textAlign: 'center',
              whiteSpace: 'nowrap',
            }}
          >
            {headerCenterLabel}
          </span>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                background: filledCount > 0 ? 'var(--hig-tint)' : 'transparent',
                color: filledCount > 0 ? '#ffffff' : 'var(--hig-label-secondary)',
                border: 'none',
                borderRadius: 999,
                padding: filledCount > 0 ? '6px 12px' : '4px 2px',
                fontSize: 10,
                fontWeight: 600,
                letterSpacing: '0.16em',
                textTransform: 'uppercase',
                cursor: 'pointer',
                transition: 'all 200ms ease',
                whiteSpace: 'nowrap',
              }}
            >
              {filledCount > 0
                ? clampedQty > 1
                  ? `SELECTED ${filledCount}/${clampedQty}`
                  : 'SELECTED ✓'
                : 'SELECTED'}
            </button>
          </div>
        </div>

        {/* Center Horizontal 3-Card Coverflow Carousel */}
        <div
          onWheel={handleStageWheel}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onPointerLeave={finishDrag}
          style={{
            position: 'relative',
            zIndex: 20,
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
            touchAction: 'pan-y',
            cursor: isDragging ? 'grabbing' : 'grab',
          }}
        >
          {deckItems.length === 0 ? (
            <div style={{ fontSize: 14, color: 'var(--hig-label-secondary)' }}>No avatars available.</div>
          ) : (
            <>
              <div
                style={{
                  position: 'relative',
                  width: '100%',
                  height: cardHeight + 16,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {visibleIndices.map((idx) => {
                  const item = deckItems[idx]!;
                  const offset = idx - safeActiveIndex;
                  const abs = Math.abs(offset);
                  const isCenter = offset === 0;
                  const assignedUnits = assignedUnitsForItem(item.id);
                  const isPicked = assignedUnits.length > 0;

                  const translateX = offset * cardStepX + dragOffsetPx * (isCenter ? 0.65 : 0.45);
                  const scale = isCenter ? 1 : abs === 1 ? 0.81 : 0.66;
                  const opacity = isCenter ? 1 : abs === 1 ? 0.92 : 0;
                  const zIndex = 30 - abs * 10;

                  return (
                    <div
                      key={item.id}
                      onClick={() => {
                        if (dragMovedRef.current) return;
                        if (!isCenter) {
                          setActiveIndex(idx);
                        } else {
                          toggleCardSelection(item.id);
                        }
                      }}
                      style={{
                        position: 'absolute',
                        width: cardWidth,
                        height: cardHeight,
                        borderRadius: isMobile ? 20 : 24,
                        overflow: 'hidden',
                        background:
                          mode === 'upload'
                            ? '#e5e7eb'
                            : activePalette.swatchCss || '#e9eaee',
                        boxShadow: isCenter
                          ? isPicked
                            ? '0 28px 64px rgba(15, 23, 42, 0.24), 0 0 0 2.5px #111827'
                            : '0 28px 64px rgba(15, 23, 42, 0.22), 0 6px 18px rgba(15, 23, 42, 0.08)'
                          : '0 14px 32px rgba(15, 23, 42, 0.14)',
                        transform: `translate3d(${translateX}px, 0, 0) scale(${scale})`,
                        opacity,
                        zIndex,
                        transition: isDragging
                          ? 'opacity 220ms ease'
                          : 'transform 480ms cubic-bezier(0.22, 1, 0.36, 1), opacity 360ms ease, box-shadow 300ms ease',
                        cursor: 'pointer',
                        pointerEvents: abs <= 1 ? 'auto' : 'none',
                        willChange: 'transform, opacity',
                      }}
                    >
                      {isCenter && !item.isUploaded && styleSupportsExpr && hasActiveExpressionAnim ? (
                        <NftAvatar3DCanvas
                          styleSlug={styleSlug}
                          seed={item.seed}
                          paletteId={activePalette.id}
                          preset={expressionPreset}
                          speed={expressionSpeed}
                          customFrames={effectiveCustomFrames}
                          fallbackImageUrl={item.imageUrl}
                          alt={item.title}
                          showEngineBadge={false}
                        />
                      ) : (
                        <img
                          src={item.imageUrl}
                          alt={item.title}
                          draggable={false}
                          style={{
                            width: '100%',
                            height: '100%',
                            objectFit: 'cover',
                            display: 'block',
                          }}
                        />
                      )}

                      {isPicked && (
                        <div
                          style={{
                            position: 'absolute',
                            top: 14,
                            right: 14,
                            padding: '4px 10px',
                            borderRadius: 999,
                            background: 'rgba(17, 24, 39, 0.86)',
                            color: '#ffffff',
                            fontSize: 11,
                            fontWeight: 600,
                            letterSpacing: '0.02em',
                            backdropFilter: 'blur(8px)',
                          }}
                        >
                          {clampedQty > 1
                            ? `✓ ${assignedUnits.map((u) => `#${u + 1}`).join(', ')}`
                            : '✓ Selected'}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Clean Single Centered Title Underneath Active Card */}
              <div
                style={{
                  marginTop: isMobile ? 16 : 22,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 6,
                  minHeight: 54,
                }}
              >
                <div
                  key={currentCard?.id || 'empty'}
                  style={{
                    fontSize: isMobile ? 21 : 25,
                    fontWeight: 600,
                    letterSpacing: '-0.02em',
                    color: 'var(--hig-label)',
                    lineHeight: 1.15,
                    textAlign: 'center',
                  }}
                >
                  {currentCard?.title || styleDesc.name}
                </div>

                {currentCard && (
                  <button
                    type="button"
                    onClick={() => toggleCardSelection(currentCard.id)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: '2px 8px',
                      fontSize: 11.5,
                      fontWeight: 500,
                      color: currentAssignedUnits.length > 0 ? 'var(--hig-tint)' : 'var(--hig-label-secondary)',
                      cursor: 'pointer',
                    }}
                  >
                    {currentAssignedUnits.length > 0
                      ? clampedQty > 1
                        ? `Selected for unit ${currentAssignedUnits.map((u) => `#${u + 1}`).join(', ')}`
                        : 'Selected · tap to unselect'
                      : clampedQty > 1
                        ? `Tap card to select for unit #${activeUnitSlot + 1}`
                        : 'Tap card to select'}
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        {/* Quiet Minimal Bottom Footer */}
        <div
          style={{
            position: 'relative',
            zIndex: 30,
            display: 'grid',
            gridTemplateColumns: '1fr auto 1fr',
            alignItems: 'center',
            padding: isMobile ? '10px 18px 16px' : '10px 26px 20px',
            fontSize: 10,
            fontWeight: 600,
            letterSpacing: '0.16em',
            color: 'var(--hig-label-secondary)',
            textTransform: 'uppercase',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              disabled={safeActiveIndex <= 0}
              onClick={() => stepCard(-1)}
              style={{
                background: 'transparent',
                border: 'none',
                padding: 0,
                fontSize: 10,
                fontWeight: 600,
                letterSpacing: '0.16em',
                textTransform: 'uppercase',
                color: 'var(--hig-label-secondary)',
                opacity: safeActiveIndex <= 0 ? 0.35 : 1,
                cursor: safeActiveIndex <= 0 ? 'default' : 'pointer',
              }}
            >
              PREV
            </button>
            <button
              type="button"
              disabled={safeActiveIndex >= deckItems.length - 1}
              onClick={() => stepCard(1)}
              style={{
                background: 'transparent',
                border: 'none',
                padding: 0,
                fontSize: 10,
                fontWeight: 600,
                letterSpacing: '0.16em',
                textTransform: 'uppercase',
                color: 'var(--hig-label-secondary)',
                opacity: safeActiveIndex >= deckItems.length - 1 ? 0.35 : 1,
                cursor: safeActiveIndex >= deckItems.length - 1 ? 'default' : 'pointer',
              }}
            >
              NEXT
            </button>
          </div>

          {/* Center: Minimal unit dots when minting >1 unit, else quiet counter */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
            {clampedQty > 1 ? (
              normalizedPicks.map((pickVal, slotIdx) => {
                const isTarget = slotIdx === activeUnitSlot;
                return (
                  <button
                    key={slotIdx}
                    type="button"
                    title={`Unit #${slotIdx + 1}${pickVal ? ' (selected)' : ''}`}
                    onClick={() => {
                      setActiveUnitSlot(slotIdx);
                      if (pickVal) {
                        const found = deckItems.findIndex((it) => it.id === pickVal);
                        if (found >= 0) setActiveIndex(found);
                      }
                    }}
                    style={{
                      width: isTarget ? 22 : 16,
                      height: 16,
                      borderRadius: 999,
                      border: isTarget
                        ? '1.5px solid var(--hig-tint)'
                        : '1px solid var(--hig-separator-opaque)',
                      background: pickVal ? 'var(--hig-tint)' : 'transparent',
                      color: pickVal ? '#ffffff' : 'var(--hig-label-secondary)',
                      fontSize: 9,
                      fontWeight: 700,
                      padding: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      transition: 'all 180ms ease',
                    }}
                  >
                    {slotIdx + 1}
                  </button>
                );
              })
            ) : (
              <span>
                {safeActiveIndex + 1} / {deckItems.length}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 12 }}>
            {mode === 'dicebear' && !readOnlyStyle && (
              <button
                type="button"
                onClick={() => {
                  setBatchNonce((n) => n + 1);
                  setActiveIndex(0);
                }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  padding: 0,
                  fontSize: 10,
                  fontWeight: 600,
                  letterSpacing: '0.16em',
                  textTransform: 'uppercase',
                  color: 'var(--hig-label-secondary)',
                  cursor: 'pointer',
                }}
              >
                SHUFFLE
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              style={{
                background: 'transparent',
                border: 'none',
                padding: 0,
                fontSize: 10,
                fontWeight: 600,
                letterSpacing: '0.16em',
                textTransform: 'uppercase',
                color: 'var(--hig-label)',
                cursor: 'pointer',
              }}
            >
              DONE
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
