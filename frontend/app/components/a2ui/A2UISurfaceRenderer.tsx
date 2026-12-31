'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  A2UI_PROTOCOL_VERSION,
  getByA2UIPath,
  isA2UIPathRef,
  resolveA2UIValue,
  setByA2UIPath,
  type A2UIActionDescriptor,
  type A2UIActionDispatchResult,
  type A2UIActionEnvelopeClient,
  type A2UIComponentNodeClient,
  type A2UISurfaceEnvelopeClient,
} from '../../lib/a2ui';
import {
  buildDiceBearExpressionPreviewUrlClient,
  buildDiceBearUrlClient,
  formatProjectUrlHost,
  getDiceBearPalette,
  getDiceBearStyle,
  normalizeClientProjectUrl,
  sanitizeSeedClient,
  type DiceBearFormat,
  type DiceBearStyleSlug,
  type ExpressionAnimationPresetId,
  type ExpressionMotionMode,
  type NftArtStudioPayloadClient,
  type NftArtworkSelection,
} from '../../lib/dicebearCatalog';
import { IWALLET_A2UI_CATALOG } from './iWalletCatalog';

export interface A2UISurfaceRendererProps {
  surface: A2UISurfaceEnvelopeClient;
  isMobile?: boolean;
  isActiveSurface?: boolean;
  onUserActivate?: () => void;
  onAction: (envelope: A2UIActionEnvelopeClient) => Promise<A2UIActionDispatchResult | void> | void;
  onNftArtworkSelectionChange?: (selection: NftArtworkSelection) => void;
}

const MAX_RENDER_DEPTH = 24;

export default function A2UISurfaceRenderer({
  surface,
  isMobile = false,
  isActiveSurface = false,
  onUserActivate,
  onAction,
  onNftArtworkSelectionChange,
}: A2UISurfaceRendererProps) {
  const [dataModel, setDataModel] = useState<Record<string, unknown>>(() => surface.dataModel || {});
  const dataModelRef = useRef<Record<string, unknown>>(dataModel);
  dataModelRef.current = dataModel;

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusSuccess, setStatusSuccess] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [hasConfiguredInModal, setHasConfiguredInModal] = useState<boolean>(false);
  const [autoPickDismissed, setAutoPickDismissed] = useState<boolean>(false);
  const [portalMounted, setPortalMounted] = useState<boolean>(false);

  const latestNftSelectionRef = useRef<NftArtworkSelection | null>(null);
  const userInteractedRef = useRef<boolean>(false);
  const autoOpenedSurfaceIdRef = useRef<string | null>(null);

  const nodeMap = useMemo(() => {
    const map = new Map<string, A2UIComponentNodeClient>();
    for (const node of surface.components || []) {
      map.set(node.id, node);
    }
    return map;
  }, [surface.components]);

  const pickerNode = useMemo(
    () => (surface.components || []).find((c) => c.component === 'iwallet:NftPicturePicker') || null,
    [surface.components]
  );
  const studioPayload = (pickerNode?.props?.studioPayload || null) as NftArtStudioPayloadClient | null;
  const isModalSurface = Boolean(surface.presentation === 'modal' || pickerNode);
  const isMint = dataModel.intent === 'mint' || studioPayload?.intent === 'mint';
  const isLockedCollection = Boolean(isMint && studioPayload?.lockedCollectionStyle);
  const requiresInviteCodeField = nodeMap.has('field-invite-code');
  const [detailsOpen, setDetailsOpen] = useState<boolean>(
    () => !isLockedCollection || requiresInviteCodeField
  );

  useEffect(() => {
    setPortalMounted(true);
  }, []);

  // Reset surface dataModel & interaction latch only when a different surfaceId mounts
  useEffect(() => {
    setDataModel(surface.dataModel || {});
    setBusyAction(null);
    setStatusError(null);
    setStatusSuccess(null);
    setModalOpen(false);
    setHasConfiguredInModal(false);
    setAutoPickDismissed(false);
    setDetailsOpen(
      !Boolean(
        (surface.dataModel?.intent === 'mint' || studioPayload?.intent === 'mint') &&
          studioPayload?.lockedCollectionStyle
      ) || Boolean((surface.components || []).some((c) => c.id === 'field-invite-code'))
    );
    userInteractedRef.current = false;
  }, [surface.surfaceId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lock body scroll and bind Escape key while modal is open
  useEffect(() => {
    if (!modalOpen || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyAction) {
        if (document.querySelector('[data-nft-deck-modal="true"]')) return;
        setModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [modalOpen, busyAction]);

  const markSurfaceInteracted = useCallback(() => {
    userInteractedRef.current = true;
    onUserActivate?.();
  }, [onUserActivate]);

  const openModal = useCallback(() => {
    markSurfaceInteracted();
    setStatusError(null);
    setHasConfiguredInModal(true);
    setModalOpen(true);
  }, [markSurfaceInteracted]);

  // Ephemeral one-shot auto-open when freshly spawned by an explicit chooser click (never on reload)
  useEffect(() => {
    if (
      isModalSurface &&
      surface.autoOpenModal === true &&
      isActiveSurface &&
      autoOpenedSurfaceIdRef.current !== surface.surfaceId
    ) {
      autoOpenedSurfaceIdRef.current = surface.surfaceId;
      openModal();
    }
  }, [isModalSurface, surface.autoOpenModal, surface.surfaceId, isActiveSurface, openModal]);

  const handleUpdatePath = useCallback(
    (pathStr: string, value: unknown) => {
      setStatusError(null);
      setDataModel((prev) => {
        const currentVal = getByA2UIPath(prev, pathStr);
        if (currentVal === value || JSON.stringify(currentVal) === JSON.stringify(value)) {
          return prev;
        }
        const next = setByA2UIPath(prev, pathStr, value);
        dataModelRef.current = next;
        return next;
      });
      if (
        pathStr === 'form.projectUrl' &&
        isActiveSurface &&
        userInteractedRef.current &&
        latestNftSelectionRef.current &&
        onNftArtworkSelectionChange
      ) {
        const cleanUrl = normalizeClientProjectUrl(typeof value === 'string' ? value : '');
        onNftArtworkSelectionChange({
          ...latestNftSelectionRef.current,
          ...(cleanUrl ? { projectUrl: cleanUrl } : { projectUrl: undefined }),
        });
      }
    },
    [isActiveSurface, onNftArtworkSelectionChange]
  );

  const handleArtworkBridge = useCallback(
    (selection: NftArtworkSelection) => {
      latestNftSelectionRef.current = selection;
      if (isActiveSurface && userInteractedRef.current) {
        onNftArtworkSelectionChange?.(selection);
      }
    },
    [isActiveSurface, onNftArtworkSelectionChange]
  );

  const handleDispatchAction = useCallback(
    async (action: A2UIActionDescriptor) => {
      if (busyAction) return;
      markSurfaceInteracted();
      setBusyAction(action.name);
      setStatusError(null);
      setStatusSuccess(null);
      try {
        const envelope: A2UIActionEnvelopeClient = {
          version: A2UI_PROTOCOL_VERSION,
          kind: 'a2ui_action',
          surfaceId: surface.surfaceId,
          actionName: action.name,
          context: {
            ...dataModelRef.current,
            ...(action.payload || {}),
          },
        };
        const result = await onAction(envelope);
        if (result && result.ok === false) {
          setStatusError(
            result.error || 'Could not complete that action. Check your inputs and try again.'
          );
        } else {
          if (result?.message) {
            setStatusSuccess(result.message);
          }
          if (isModalSurface) {
            setModalOpen(false);
          }
        }
      } catch (err) {
        setStatusError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, isModalSurface, markSurfaceInteracted, onAction, surface.surfaceId]
  );

  const renderNode = useCallback(
    (
      nodeId: string,
      visited: Set<string>,
      depth: number,
      inModalCtx = false
    ): React.ReactNode => {
      if (depth > MAX_RENDER_DEPTH || visited.has(nodeId)) return null;
      const node = nodeMap.get(nodeId);
      if (!node) return null;

      if (node.visible !== undefined) {
        const vis = isA2UIPathRef(node.visible)
          ? Boolean(getByA2UIPath(dataModel, node.visible['@path']))
          : Boolean(node.visible);
        if (!vis) return null;
      }

      const renderer = IWALLET_A2UI_CATALOG[node.component];
      if (!renderer) {
        return null;
      }

      const nextVisited = new Set(visited);
      nextVisited.add(nodeId);

      const resolvedProps: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(node.props || {})) {
        if (key === 'bind' || key.startsWith('bind') || key === 'action' || key === 'studioPayload') {
          resolvedProps[key] = val;
        } else {
          resolvedProps[key] = resolveA2UIValue(dataModel, val);
        }
      }

      const childNodes = Array.isArray(node.children)
        ? node.children.map((childId) => (
            <React.Fragment key={childId}>
              {renderNode(childId, nextVisited, depth + 1, inModalCtx)}
            </React.Fragment>
          ))
        : null;

      return (
        <React.Fragment key={node.id}>
          {renderer(resolvedProps, childNodes, {
            dataModel,
            isMobile,
            isActiveSurface,
            inModal: inModalCtx,
            autoPickDismissed,
            onAutoPickDismissedChange: setAutoPickDismissed,
            busyAction,
            onUpdatePath: handleUpdatePath,
            onDispatchAction: handleDispatchAction,
            onUserActivate: markSurfaceInteracted,
            onNftArtworkSelectionChange: handleArtworkBridge,
          })}
        </React.Fragment>
      );
    },
    [
      nodeMap,
      dataModel,
      isMobile,
      isActiveSurface,
      autoPickDismissed,
      busyAction,
      handleUpdatePath,
      handleDispatchAction,
      markSurfaceInteracted,
      handleArtworkBridge,
    ]
  );

  // Derived visual state for minimalist inline chat row & modal chrome
  const modalSummary = useMemo(() => {
    const formObj =
      dataModel.form && typeof dataModel.form === 'object' && !Array.isArray(dataModel.form)
        ? (dataModel.form as Record<string, unknown>)
        : {};
    const artObj =
      dataModel.artwork && typeof dataModel.artwork === 'object' && !Array.isArray(dataModel.artwork)
        ? (dataModel.artwork as Record<string, unknown>)
        : {};

    const targetQty = Math.max(
      1,
      Math.min(10, Math.floor(Number(formObj.quantity ?? studioPayload?.quantity ?? 1) || 1))
    );
    const artMode: 'dicebear' | 'upload' = artObj.mode === 'upload' ? 'upload' : 'dicebear';
    const pickedSeeds = Array.isArray(artObj.dicebearEditionSeeds)
      ? artObj.dicebearEditionSeeds.filter((s): s is string => typeof s === 'string' && Boolean(s.trim()))
      : [];
    const pickedUploadUrls = Array.isArray(artObj.customImageUrls)
      ? artObj.customImageUrls.filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u.trim()))
      : [];
    const activeStyleSlug = (
      typeof artObj.dicebearStyle === 'string' && artObj.dicebearStyle.trim()
        ? artObj.dicebearStyle.trim()
        : studioPayload?.selectedStyle || 'voxel-art'
    ) as DiceBearStyleSlug;
    const styleDesc = getDiceBearStyle(activeStyleSlug);
    const palette = getDiceBearPalette(
      typeof artObj.dicebearPaletteId === 'string' && artObj.dicebearPaletteId.trim()
        ? artObj.dicebearPaletteId.trim()
        : studioPayload?.selectedPaletteId || styleDesc.defaultPaletteId
    );
    const backgroundColor =
      (typeof artObj.dicebearBackground === 'string' && artObj.dicebearBackground.trim()) ||
      (isLockedCollection && studioPayload?.backgroundColor?.trim()) ||
      palette.backgroundColor;
    const format: DiceBearFormat = artObj.dicebearFormat === 'png' ? 'png' : 'svg';
    const animated = artObj.dicebearAnimated !== false;
    const exprPreset =
      typeof artObj.expressionPreset === 'string' && artObj.expressionPreset.trim()
        ? (artObj.expressionPreset.trim() as ExpressionAnimationPresetId)
        : studioPayload?.expressionPreset || null;
    const exprMotion = (
      typeof artObj.expressionMotion === 'string'
        ? artObj.expressionMotion
        : studioPayload?.expressionMotion || 'still'
    ) as ExpressionMotionMode;
    const exprSpeed =
      typeof artObj.expressionSpeed === 'number'
        ? artObj.expressionSpeed
        : typeof studioPayload?.expressionSpeed === 'number'
          ? studioPayload.expressionSpeed
          : 1;
    const exprCustomFrames = Array.isArray(artObj.expressionCustomFrames)
      ? (artObj.expressionCustomFrames as Array<Record<string, string>>)
      : Array.isArray(studioPayload?.expressionCustomFrames)
        ? studioPayload.expressionCustomFrames
        : undefined;
    const hasExprAnim = Boolean(
      format === 'svg' && (exprPreset || (exprCustomFrames && exprCustomFrames.length >= 2))
    );

    const seedPrefix = sanitizeSeedClient(
      String(
        artObj.dicebearSeedPrefix ||
          studioPayload?.seedPrefix ||
          formObj.name ||
          studioPayload?.collectionName ||
          styleDesc.sampleSeed
      )
    );
    const startEdition = Math.max(1, Math.floor(Number(studioPayload?.startEdition) || 1));

    const buildSeedUrl = (seed: string): string => {
      if (hasExprAnim) {
        return buildDiceBearExpressionPreviewUrlClient({
          style: activeStyleSlug,
          seed,
          preset: exprPreset,
          customFrames: exprCustomFrames,
          motion: exprMotion,
          speed: exprSpeed,
          paletteId: palette.id,
          backgroundColor,
          backgroundFill: palette.backgroundFill,
        });
      }
      return buildDiceBearUrlClient({
        style: activeStyleSlug,
        seed,
        format,
        animated,
        paletteId: palette.id,
        backgroundColor,
        backgroundFill: palette.backgroundFill,
      });
    };

    const selectedThumbs: Array<{ key: string; url: string; label: string }> =
      artMode === 'upload'
        ? pickedUploadUrls.map((u, i) => ({ key: `${u}-${i}`, url: u, label: `${i + 1}` }))
        : pickedSeeds.map((seed, i) => ({
            key: `${seed}-${i}`,
            url: buildSeedUrl(seed),
            label: `${i + 1}`,
          }));

    const fallbackThumbs: Array<{ key: string; url: string; label: string }> =
      artMode === 'upload' &&
      Array.isArray(studioPayload?.customImageUrls) &&
      studioPayload.customImageUrls.length > 0
        ? studioPayload.customImageUrls.slice(0, 3).map((u, i) => ({
            key: `up-${i}-${u.slice(-8)}`,
            url: u,
            label: `${i + 1}`,
          }))
        : Array.from({ length: 3 }, (_, i) => {
            const edNum = startEdition + i;
            const seed = `${seedPrefix}-ed-${edNum}`;
            return {
              key: seed,
              url: buildSeedUrl(seed),
              label: `${edNum}`,
            };
          });

    const submitNode = nodeMap.get('btn-submit');
    const submitAction =
      submitNode?.props?.action && typeof submitNode.props.action === 'object'
        ? (submitNode.props.action as A2UIActionDescriptor)
        : null;
    const cleanProjectUrl = normalizeClientProjectUrl(
      typeof formObj.projectUrl === 'string' ? formObj.projectUrl : ''
    );
    const projectUrlHost = cleanProjectUrl ? formatProjectUrlHost(cleanProjectUrl) : '';
    const displayName = String(
      formObj.name || studioPayload?.lockedCollectionName || studioPayload?.collectionName || ''
    ).trim();
    const tierLabel = String(formObj.tier || 'Standard').trim();
    const lockInKiosk = Boolean(formObj.lockInKiosk);

    const shortTitle = displayName || (isMint ? 'Mint NFT' : 'New Collection');
    const shortStyle =
      artMode === 'upload'
        ? pickedUploadUrls.length > 0
          ? `${pickedUploadUrls.length} uploaded`
          : 'Upload'
        : styleDesc.name;
    const primaryActionLabel = isMint
      ? targetQty > 1
        ? `Mint ${targetQty}`
        : 'Mint'
      : 'Launch';

    return {
      targetQty,
      artMode,
      styleName: shortStyle,
      selectedThumbs,
      fallbackThumbs,
      activePickedCount: selectedThumbs.length,
      submitAction,
      primaryActionLabel,
      projectUrlHost,
      displayName,
      shortTitle,
      tierLabel,
      lockInKiosk,
    };
  }, [dataModel, isLockedCollection, isMint, nodeMap, studioPayload]);

  // Standard inline rendering for lightweight non-modal A2UI surfaces
  if (!isModalSurface) {
    return (
      <div
        data-a2ui-surface={surface.surfaceId}
        data-a2ui-version={surface.version}
        data-interactive-chart="true"
        onPointerDownCapture={markSurfaceInteracted}
        onChangeCapture={markSurfaceInteracted}
        style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}
      >
        {renderNode(surface.rootId, new Set<string>(), 0, false)}

        {statusError && (
          <div
            role="alert"
            style={{
              borderLeft: '2.5px solid var(--hig-red)',
              background: 'rgba(215, 0, 21, 0.08)',
              color: 'var(--hig-red)',
              fontSize: 12,
              padding: '8px 12px',
              borderRadius: 8,
            }}
          >
            {statusError}
          </div>
        )}

        {statusSuccess && (
          <div
            role="status"
            style={{
              borderLeft: '2.5px solid var(--hig-green)',
              background: 'var(--hig-green-soft)',
              color: 'var(--hig-green)',
              fontSize: 12,
              padding: '8px 12px',
              borderRadius: 8,
            }}
          >
            {statusSuccess}
          </div>
        )}
      </div>
    );
  }

  // MINIMALIST MODAL PRESENTATION: Single clean inline row in chat + calm gallery modal
  const hasStructuredStudioLayout = nodeMap.has('art-picker') && nodeMap.has('form-stack');
  const launcherCtaLabel =
    surface.triggerLabel ||
    (isMint
      ? modalSummary.targetQty > 1
        ? `Select ${modalSummary.targetQty}`
        : 'Select'
      : 'Open studio');

  const showDirectSubmitOnCard = Boolean(
    modalSummary.submitAction &&
      ((isMint && modalSummary.activePickedCount > 0) || (!isMint && hasConfiguredInModal))
  );
  const inlineThumbs =
    modalSummary.selectedThumbs.length > 0
      ? modalSummary.selectedThumbs.slice(0, 3)
      : modalSummary.fallbackThumbs.slice(0, 3);
  const isFullSelection = isMint && modalSummary.activePickedCount === modalSummary.targetQty;

  return (
    <div
      data-a2ui-surface={surface.surfaceId}
      data-a2ui-version={surface.version}
      data-a2ui-presentation="modal"
      data-interactive-chart="true"
      style={{ width: '100%', maxWidth: 520, display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {/* Minimalist Single-Row Inline Chat Trigger */}
      <div
        style={{
          width: '100%',
          borderRadius: 14,
          background: 'var(--hig-surface)',
          border: '1px solid var(--hig-separator)',
          boxShadow: 'var(--hig-shadow-sm)',
          padding: isMobile ? '9px 11px' : '10px 13px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          color: 'var(--hig-label)',
        }}
      >
        <button
          type="button"
          onClick={openModal}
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
          {/* Quiet Stacked Mini Preview Strip */}
          <div style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
            {inlineThumbs.map((thumb, idx) => {
              const isPicked = modalSummary.selectedThumbs.length > 0;
              return (
                <div
                  key={thumb.key}
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 8,
                    overflow: 'hidden',
                    background: 'var(--hig-surface-secondary)',
                    border: isPicked
                      ? '1.5px solid var(--hig-tint)'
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
              );
            })}
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
              minWidth: 0,
            }}
          >
            <span
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: 'var(--hig-label)',
                letterSpacing: '-0.01em',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {modalSummary.shortTitle}
            </span>
            <span
              style={{
                fontSize: 11.5,
                color: isFullSelection ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {isMint
                ? hasConfiguredInModal || modalSummary.activePickedCount > 0
                  ? `${modalSummary.styleName} · ${modalSummary.activePickedCount} / ${modalSummary.targetQty}`
                  : `${modalSummary.styleName} · ${modalSummary.targetQty} ${
                      modalSummary.targetQty > 1 ? 'NFTs' : 'NFT'
                    }`
                : modalSummary.styleName}
            </span>
          </div>
        </button>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {showDirectSubmitOnCard ? (
            <>
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={openModal}
                style={{
                  height: 32,
                  padding: '0 10px',
                  borderRadius: 999,
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: busyAction ? 'not-allowed' : 'pointer',
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--hig-label-secondary)',
                }}
              >
                Edit
              </button>
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => {
                  if (modalSummary.submitAction) {
                    void handleDispatchAction(modalSummary.submitAction);
                  }
                }}
                style={{
                  height: 32,
                  padding: '0 14px',
                  borderRadius: 999,
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: busyAction ? 'not-allowed' : 'pointer',
                  background: 'var(--hig-tint)',
                  border: 'none',
                  color: 'var(--hig-tint-fg, #ffffff)',
                  opacity: busyAction ? 0.6 : 1,
                }}
              >
                {busyAction ? 'Minting…' : modalSummary.primaryActionLabel}
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={openModal}
              style={{
                height: 32,
                padding: '0 13px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 500,
                cursor: busyAction ? 'not-allowed' : 'pointer',
                background: 'var(--hig-fill-tertiary)',
                border: '1px solid var(--hig-separator)',
                color: 'var(--hig-label)',
                opacity: busyAction ? 0.6 : 1,
              }}
            >
              {busyAction ? 'Submitting…' : launcherCtaLabel}
            </button>
          )}
        </div>
      </div>

      {statusError && !modalOpen && (
        <div
          role="alert"
          style={{
            color: 'var(--hig-red)',
            fontSize: 12,
            padding: '2px 4px',
          }}
        >
          {statusError}
        </div>
      )}

      {statusSuccess && !modalOpen && (
        <div
          role="status"
          style={{
            color: 'var(--hig-green)',
            fontSize: 12,
            padding: '2px 4px',
          }}
        >
          {statusSuccess}
        </div>
      )}

      {/* Minimalist Unified A2UI Modal (Portal) */}
      {portalMounted &&
        modalOpen &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={modalSummary.shortTitle}
            data-a2ui-modal={surface.surfaceId}
            onPointerDownCapture={markSurfaceInteracted}
            onChangeCapture={markSurfaceInteracted}
            onClick={() => {
              if (!busyAction) setModalOpen(false);
            }}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 9990,
              background: 'rgba(0, 0, 0, 0.42)',
              backdropFilter: 'blur(18px) saturate(160%)',
              WebkitBackdropFilter: 'blur(18px) saturate(160%)',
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
                background: 'var(--hig-surface)',
                border: '1px solid var(--hig-separator)',
                borderRadius: 22,
                boxShadow: 'var(--hig-shadow-sheet)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                color: 'var(--hig-label)',
              }}
            >
              {/* Clean Minimal Header */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: isMobile ? '14px 16px' : '16px 20px',
                  borderBottom: '1px solid var(--hig-separator)',
                  flexShrink: 0,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
                  <span
                    style={{
                      fontSize: 15,
                      fontWeight: 600,
                      letterSpacing: '-0.015em',
                      color: 'var(--hig-label)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {modalSummary.shortTitle}
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--hig-label-secondary)', whiteSpace: 'nowrap' }}>
                    {modalSummary.styleName}
                  </span>
                </div>

                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 14, flexShrink: 0 }}>
                  {isMint && (
                    <span
                      style={{
                        fontSize: 12,
                        fontVariantNumeric: 'tabular-nums',
                        color: isFullSelection ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                        fontWeight: isFullSelection ? 600 : 400,
                      }}
                    >
                      {modalSummary.activePickedCount} / {modalSummary.targetQty}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => setModalOpen(false)}
                    aria-label="Close"
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 999,
                      border: 'none',
                      background: 'var(--hig-fill-tertiary)',
                      color: 'var(--hig-label-secondary)',
                      fontSize: 14,
                      lineHeight: 1,
                      cursor: busyAction ? 'not-allowed' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    ✕
                  </button>
                </div>
              </div>

              {/* Scrollable Gallery & Optional Details Body */}
              <div
                style={{
                  flex: 1,
                  overflowY: 'auto',
                  padding: isMobile ? '14px 16px' : '18px 20px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 16,
                }}
              >
                {hasStructuredStudioLayout ? (
                  <>
                    {renderNode('art-picker', new Set<string>(), 0, true)}

                    {isLockedCollection ? (
                      <div
                        style={{
                          borderTop: '1px solid var(--hig-separator)',
                          paddingTop: 12,
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setDetailsOpen((prev) => !prev)}
                          style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                            padding: '2px 0',
                            background: 'transparent',
                            border: 'none',
                            color: 'var(--hig-label-secondary)',
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--hig-label-secondary)' }}>
                            Details {detailsOpen ? '▴' : '▾'}
                          </span>
                          <span style={{ fontSize: 11.5, color: 'var(--hig-label-tertiary)' }}>
                            {[
                              `Qty ${modalSummary.targetQty}`,
                              modalSummary.lockInKiosk ? 'Kiosk' : 'iWallet Vault',
                              modalSummary.projectUrlHost || '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </button>
                        {detailsOpen && (
                          <div style={{ paddingTop: 14 }}>
                            {renderNode('form-stack', new Set<string>(), 0, true)}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div
                        style={{
                          borderTop: '1px solid var(--hig-separator)',
                          paddingTop: 16,
                        }}
                      >
                        {renderNode('form-stack', new Set<string>(), 0, true)}
                      </div>
                    )}
                  </>
                ) : (
                  renderNode(surface.rootId, new Set<string>(), 0, true)
                )}
              </div>

              {statusError && (
                <div
                  role="alert"
                  style={{
                    borderTop: '1px solid rgba(215, 0, 21, 0.25)',
                    background: 'rgba(215, 0, 21, 0.08)',
                    color: 'var(--hig-red)',
                    fontSize: 12,
                    padding: '9px 20px',
                    flexShrink: 0,
                  }}
                >
                  {statusError}
                </div>
              )}

              {/* Clean Minimal Sticky Footer */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: isMobile ? '12px 16px' : '13px 20px',
                  borderTop: '1px solid var(--hig-separator)',
                  background: 'var(--hig-surface)',
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                  }}
                >
                  {isMint && modalSummary.selectedThumbs.length > 0 ? (
                    modalSummary.selectedThumbs.map((thumb) => (
                      <div
                        key={`footer-q-${thumb.key}`}
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: 6,
                          overflow: 'hidden',
                          border: '1px solid var(--hig-separator)',
                          background: 'var(--hig-surface-secondary)',
                          flexShrink: 0,
                        }}
                      >
                        <img
                          src={thumb.url}
                          alt=""
                          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                        />
                      </div>
                    ))
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>
                      {isMint
                        ? modalSummary.targetQty > 1
                          ? `Select up to ${modalSummary.targetQty} avatars`
                          : 'Select an avatar'
                        : 'Ready to deploy on Sui'}
                    </span>
                  )}
                </div>

                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => setModalOpen(false)}
                    style={{
                      height: 34,
                      padding: '0 12px',
                      borderRadius: 999,
                      fontSize: 12.5,
                      fontWeight: 500,
                      cursor: busyAction ? 'not-allowed' : 'pointer',
                      background: 'transparent',
                      border: 'none',
                      color: 'var(--hig-label-secondary)',
                    }}
                  >
                    Cancel
                  </button>
                  {modalSummary.submitAction ? (
                    <button
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={() => void handleDispatchAction(modalSummary.submitAction!)}
                      style={{
                        height: 34,
                        padding: '0 16px',
                        borderRadius: 999,
                        fontSize: 12.5,
                        fontWeight: 600,
                        cursor: busyAction ? 'not-allowed' : 'pointer',
                        background: 'var(--hig-tint)',
                        border: 'none',
                        color: 'var(--hig-tint-fg, #ffffff)',
                        opacity: busyAction ? 0.6 : 1,
                      }}
                    >
                      {busyAction ? 'Submitting…' : modalSummary.primaryActionLabel}
                    </button>
                  ) : (
                    nodeMap.has('btn-submit') && renderNode('btn-submit', new Set<string>(), 0, true)
                  )}
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
