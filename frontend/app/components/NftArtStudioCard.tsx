'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { backendFetch } from '../lib/backendFetch';
import { getBackendBaseUrl } from '../lib/googleAuth';
import {
  ANIMATED_DICEBEAR_STYLES,
  buildDiceBearEditionBatchClient,
  buildDiceBearUrlClient,
  DICEBEAR_API_VERSION,
  DICEBEAR_CATEGORIES,
  DICEBEAR_PALETTES,
  DICEBEAR_STYLES,
  getDiceBearPalette,
  getDiceBearStyle,
  recommendDiceBearStylesForTemplate,
  sanitizeSeedClient,
  type DiceBearCategoryId,
  type DiceBearFormat,
  type DiceBearStyleSlug,
  type NftArtStudioPayloadClient,
  type NftArtworkSelection,
  type NftTemplateKindClient,
  type UploadedArtAssetClient,
} from '../lib/dicebearCatalog';

export interface NftArtStudioCardProps {
  /** `inline` renders inside AI Chat/Voice Stage with direct agent launch/mint actions; `embedded` integrates inside Contract Studio drawer. */
  variant?: 'inline' | 'embedded';
  initialPayload?: NftArtStudioPayloadClient | null;
  templateKind?: NftTemplateKindClient;
  collectionName?: string;
  isMobile?: boolean;
  onSelectionChange?: (selection: NftArtworkSelection) => void;
  onDispatchPrompt?: (prompt: string) => void;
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
  initialPayload,
  templateKind: propTemplateKind,
  collectionName: propCollectionName,
  isMobile = false,
  onSelectionChange,
  onDispatchPrompt,
}: NftArtStudioCardProps) {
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
    DiceBearCategoryId | 'recommended' | 'animated'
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

  // Inline quick-launch fields
  const [inlineName, setInlineName] = useState<string>(
    initialPayload?.collectionName || propCollectionName || ''
  );
  const [inlineQty, setInlineQty] = useState<number>(initialPayload?.quantity || 4);

  // Custom Collection Uploader state
  const [uploadedAssets, setUploadedAssets] = useState<UploadedArtAssetClient[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [hoveredStyle, setHoveredStyle] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Sync collectionName changes cleanly in embedded studio mode
  useEffect(() => {
    if (variant === 'embedded' && propCollectionName?.trim()) {
      setSeedPrefix(sanitizeSeedClient(propCollectionName, 'iwallet-genesis'));
    }
  }, [variant, propCollectionName]);

  const activePalette = useMemo(() => getDiceBearPalette(paletteId), [paletteId]);
  const activeStyleDesc = useMemo(() => getDiceBearStyle(selectedStyle), [selectedStyle]);

  const effectiveSeed = useMemo(() => {
    const clean = sanitizeSeedClient(
      seedPrefix || inlineName || propCollectionName || activeStyleDesc.sampleSeed
    );
    return seedNonce > 0 ? `${clean}-v${seedNonce}` : clean;
  }, [seedPrefix, inlineName, propCollectionName, activeStyleDesc.sampleSeed, seedNonce]);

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
    return DICEBEAR_STYLES.filter((s) => s.categoryId === activeCategory);
  }, [activeCategory, recommendedStyles, styleSearch]);

  const editionPreviews = useMemo(
    () =>
      buildDiceBearEditionBatchClient({
        style: selectedStyle,
        seedPrefix: effectiveSeed,
        count: 4,
        format,
        animated: liveMotion,
        paletteId: activePalette.id,
        backgroundColor: activePalette.backgroundColor,
        backgroundFill: activePalette.backgroundFill,
      }),
    [selectedStyle, effectiveSeed, format, liveMotion, activePalette]
  );

  // Notify parent embedded studio whenever artwork selection changes
  useEffect(() => {
    if (!onSelectionChange) return;
    onSelectionChange({
      mode,
      dicebearStyle: selectedStyle,
      dicebearCategory: activeStyleDesc.categoryId,
      dicebearSeedPrefix: effectiveSeed,
      dicebearPaletteId: activePalette.id,
      dicebearBackground: activePalette.backgroundColor,
      dicebearFormat: format,
      dicebearAnimated: Boolean(activeStyleDesc.animated && format === 'svg' && liveMotion),
      previewUrls:
        mode === 'upload' && uploadedAssets.length > 0
          ? uploadedAssets.map((a) => a.url)
          : editionPreviews,
      uploadedAssets,
    });
  }, [
    mode,
    selectedStyle,
    activeStyleDesc.categoryId,
    activeStyleDesc.animated,
    effectiveSeed,
    activePalette.id,
    activePalette.backgroundColor,
    format,
    liveMotion,
    editionPreviews,
    uploadedAssets,
    onSelectionChange,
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

  const buildAgentArtworkClause = () => {
    if (mode === 'upload' && uploadedAssets.length > 0) {
      const urls = uploadedAssets.map((a) => a.url);
      return `customImageUrls=${JSON.stringify(urls)}`;
    }
    return [
      `dicebearStyle="${selectedStyle}"`,
      `dicebearSeedPrefix="${effectiveSeed}"`,
      `dicebearPaletteId="${activePalette.id}"`,
      `dicebearBackground="${activePalette.backgroundColor}"`,
      `dicebearFormat="${format}"`,
      `dicebearAnimated=${Boolean(activeStyleDesc.animated && format === 'svg' && liveMotion)}`,
    ].join(', ');
  };

  const handleDispatchLaunch = () => {
    if (!onDispatchPrompt) return;
    const cleanCollName =
      inlineName.trim() || propCollectionName?.trim() || `${activeStyleDesc.name} Genesis`;
    onDispatchPrompt(
      `Launch an NFT collection named "${cleanCollName}" using templateKind="${effectiveTemplate}" with ${buildAgentArtworkClause()}, and mint ${Math.max(
        1,
        Math.min(10, inlineQty)
      )} edition${inlineQty > 1 ? 's' : ''} locked in my Sui Kiosk`
    );
  };

  const handleDispatchMintOnly = () => {
    if (!onDispatchPrompt) return;
    const cleanName = inlineName.trim() || propCollectionName?.trim() || activeStyleDesc.name;
    onDispatchPrompt(
      `Mint ${Math.max(1, Math.min(10, inlineQty))} NFT${inlineQty > 1 ? 's' : ''} named "${cleanName}" with ${buildAgentArtworkClause()} locked in my Sui Kiosk`
    );
  };

  const activeCategoryMeta =
    activeCategory === 'recommended' || activeCategory === 'animated'
      ? null
      : DICEBEAR_CATEGORIES.find((c) => c.id === activeCategory) || null;

  return (
    <div
      data-interactive-chart="true"
      style={{
        position: 'relative',
        width: '100%',
        borderRadius: variant === 'inline' ? 18 : 14,
        background:
          'linear-gradient(155deg, rgba(15, 11, 28, 0.94) 0%, rgba(10, 14, 24, 0.96) 55%, rgba(18, 12, 26, 0.95) 100%)',
        border: '1px solid rgba(168, 85, 247, 0.34)',
        boxShadow:
          variant === 'inline'
            ? '0 18px 48px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.08)'
            : '0 8px 24px rgba(0, 0, 0, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.06)',
        padding: isMobile ? 12 : 14,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        overflow: 'hidden',
        color: '#f8fafc',
      }}
    >
      {/* Subtle Ambient Agentic Glow */}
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
            'radial-gradient(circle, rgba(168,85,247,0.22) 0%, rgba(56,189,248,0.12) 45%, transparent 72%)',
          pointerEvents: 'none',
        }}
      />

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
                background: 'linear-gradient(135deg, #34d399, #38bdf8)',
                boxShadow: '0 0 12px rgba(52, 211, 153, 0.85)',
                display: 'inline-block',
              }}
            />
            <span
              style={{
                fontSize: 10,
                fontFamily: 'monospace',
                letterSpacing: '0.12em',
                fontWeight: 700,
                color: '#c4b5fd',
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
                background: 'rgba(56, 189, 248, 0.14)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
                color: '#bae6fd',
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
            background: 'rgba(255, 255, 255, 0.04)',
            border: '1px solid rgba(255, 255, 255, 0.12)',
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
              border: mode === 'dicebear' ? '1px solid rgba(168,85,247,0.55)' : '1px solid transparent',
              background:
                mode === 'dicebear'
                  ? 'linear-gradient(135deg, rgba(168,85,247,0.34), rgba(56,189,248,0.22))'
                  : 'transparent',
              color: mode === 'dicebear' ? '#f5f3ff' : 'rgba(226,232,240,0.62)',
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
              border: mode === 'upload' ? '1px solid rgba(52,211,153,0.55)' : '1px solid transparent',
              background:
                mode === 'upload'
                  ? 'linear-gradient(135deg, rgba(16,185,129,0.32), rgba(56,189,248,0.22))'
                  : 'transparent',
              color: mode === 'upload' ? '#ecfdf5' : 'rgba(226,232,240,0.62)',
              transition: 'all 0.16s ease',
            }}
          >
            ⬆ Upload Collection{uploadedAssets.length > 0 ? ` (${uploadedAssets.length})` : ''}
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
                  background: 'rgba(251, 191, 36, 0.12)',
                  border: '1px solid rgba(251, 191, 36, 0.36)',
                  color: '#fde68a',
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
                      ? 'linear-gradient(135deg, rgba(251,191,36,0.22), rgba(168,85,247,0.22))'
                      : 'rgba(255,255,255,0.04)',
                  border:
                    !styleSearch && activeCategory === 'recommended'
                      ? '1px solid rgba(251,191,36,0.58)'
                      : '1px solid rgba(255,255,255,0.1)',
                  color: !styleSearch && activeCategory === 'recommended' ? '#fef3c7' : '#cbd5e1',
                  flexShrink: 0,
                }}
              >
                <span>✦</span>
                <span>Agent Picks</span>
                <span
                  style={{
                    fontSize: 9.5,
                    opacity: 0.78,
                    background: 'rgba(0,0,0,0.32)',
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
                      ? 'linear-gradient(135deg, rgba(56,189,248,0.28), rgba(16,185,129,0.24))'
                      : 'rgba(255,255,255,0.04)',
                  border:
                    !styleSearch && activeCategory === 'animated'
                      ? '1px solid rgba(56,189,248,0.65)'
                      : '1px solid rgba(255,255,255,0.1)',
                  color: !styleSearch && activeCategory === 'animated' ? '#e0f2fe' : '#cbd5e1',
                  flexShrink: 0,
                }}
              >
                <span>⚡</span>
                <span>Animated</span>
                <span
                  style={{
                    fontSize: 9.5,
                    opacity: 0.78,
                    background: 'rgba(0,0,0,0.32)',
                    padding: '1px 5px',
                    borderRadius: 999,
                  }}
                >
                  {ANIMATED_DICEBEAR_STYLES.length}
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
                      background: isActive ? 'rgba(168,85,247,0.24)' : 'rgba(255,255,255,0.035)',
                      border: isActive
                        ? `1px solid ${cat.accentHex}`
                        : '1px solid rgba(255,255,255,0.1)',
                      color: isActive ? '#ffffff' : 'rgba(226,232,240,0.78)',
                      boxShadow: isActive ? `0 0 14px ${cat.accentHex}33` : 'none',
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
                        background: 'rgba(0,0,0,0.32)',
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
                <strong style={{ color: '#e2e8f0' }}>{activeCategoryMeta.name}:</strong>{' '}
                {activeCategoryMeta.tagline}
              </div>
            )}
            {activeCategory === 'animated' && !styleSearch && (
              <div style={{ fontSize: 10.5, color: 'rgba(125,211,252,0.9)' }}>
                ⚡ <strong style={{ color: '#e0f2fe' }}>Animated Styles ({ANIMATED_DICEBEAR_STYLES.length}):</strong>{' '}
                Native DiceBear 11.x CSS-animated SVGs that move live on Sui Display V2 &amp; wallets.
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
                    border: '1px solid rgba(255,255,255,0.14)',
                    borderRadius: 8,
                    color: '#f8fafc',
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
                    : 'repeat(auto-fill, minmax(114px, 1fr))',
                  gap: 8,
                  maxHeight: 340,
                  overflowY: 'auto',
                  paddingRight: 2,
                }}
              >
                {visibleStyles.map((styleItem) => {
                  const isSelected = selectedStyle === styleItem.slug;
                  const isHover = hoveredStyle === styleItem.slug;
                  const isPick = recommendedSet.has(styleItem.slug);
                  const stylePreviewUrl = buildDiceBearUrlClient({
                    style: styleItem.slug,
                    seed: `${effectiveSeed}-${styleItem.slug}`,
                    format,
                    animated: liveMotion && (isSelected || isHover || activeCategory === 'animated'),
                    paletteId: isSelected ? activePalette.id : styleItem.defaultPaletteId,
                  });

                  return (
                    <button
                      key={styleItem.slug}
                      type="button"
                      onClick={() => {
                        setSelectedStyle(styleItem.slug);
                        if (
                          paletteId === 'obsidian_violet' ||
                          styleItem.defaultPaletteId === 'clean_pastel'
                        ) {
                          setPaletteId(styleItem.defaultPaletteId);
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
                        padding: 7,
                        borderRadius: 12,
                        cursor: 'pointer',
                        background: isSelected
                          ? 'linear-gradient(155deg, rgba(168,85,247,0.22), rgba(56,189,248,0.14))'
                          : isHover
                            ? 'rgba(255,255,255,0.06)'
                            : 'rgba(255,255,255,0.025)',
                        border: isSelected
                          ? '1px solid rgba(192,132,252,0.85)'
                          : isHover
                            ? '1px solid rgba(168,85,247,0.45)'
                            : '1px solid rgba(255,255,255,0.09)',
                        boxShadow: isSelected ? '0 0 20px rgba(168,85,247,0.28)' : 'none',
                        transform: isHover ? 'translateY(-1px)' : 'none',
                        transition: 'all 0.16s ease',
                        gap: 5,
                      }}
                    >
                      <div
                        style={{
                          position: 'relative',
                          width: '100%',
                          aspectRatio: '1 / 1',
                          borderRadius: 9,
                          overflow: 'hidden',
                          background: 'rgba(9, 13, 24, 0.72)',
                          border: '1px solid rgba(255,255,255,0.08)',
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
                        {styleItem.animated && (
                          <span
                            style={{
                              position: 'absolute',
                              bottom: 4,
                              left: 4,
                              fontSize: 8,
                              fontWeight: 800,
                              padding: '1.5px 5px',
                              borderRadius: 999,
                              background: 'rgba(8, 47, 73, 0.86)',
                              border: '1px solid rgba(56,189,248,0.58)',
                              color: '#7dd3fc',
                              backdropFilter: 'blur(6px)',
                            }}
                          >
                            ⚡ ANIM
                          </span>
                        )}
                        {isPick && (
                          <span
                            style={{
                              position: 'absolute',
                              top: 4,
                              left: 4,
                              fontSize: 8.5,
                              fontWeight: 800,
                              padding: '2px 5px',
                              borderRadius: 999,
                              background: 'rgba(15, 11, 28, 0.82)',
                              border: '1px solid rgba(251,191,36,0.55)',
                              color: '#fde68a',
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
                              top: 4,
                              right: 4,
                              width: 18,
                              height: 18,
                              borderRadius: '50%',
                              background: 'linear-gradient(135deg, #a855f7, #38bdf8)',
                              color: '#fff',
                              fontSize: 10,
                              fontWeight: 900,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              boxShadow: '0 2px 8px rgba(0,0,0,0.45)',
                            }}
                          >
                            ✓
                          </span>
                        )}
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                        <div
                          style={{
                            fontSize: 11,
                            fontWeight: 800,
                            color: isSelected ? '#ffffff' : '#e2e8f0',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {styleItem.name}
                        </div>
                        <div
                          style={{
                            fontSize: 9,
                            color: 'rgba(148,163,184,0.85)',
                            lineHeight: 1.25,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {styleItem.creator} · {styleItem.license}
                        </div>
                      </div>
                    </button>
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

          {/* Level 3: Live Deterministic Edition Preview Strip & Customization */}
          <div
            style={{
              background: 'rgba(5, 8, 16, 0.62)',
              border: '1px solid rgba(255, 255, 255, 0.09)',
              borderRadius: 12,
              padding: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 9,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 11, fontWeight: 800, color: '#e9d5ff' }}>
                  Live Edition Series · {activeStyleDesc.name}
                </span>
                <span
                  style={{
                    fontSize: 9.5,
                    fontFamily: 'monospace',
                    color: '#6ee7b7',
                    background: 'rgba(16,185,129,0.12)',
                    border: '1px solid rgba(16,185,129,0.32)',
                    borderRadius: 999,
                    padding: '1px 6px',
                  }}
                >
                  Unique Per Edition
                </span>
                <span style={{ fontSize: 9.5, color: 'rgba(148,163,184,0.82)' }}>
                  {activeStyleDesc.creator} · {activeStyleDesc.license}
                </span>
              </div>

              {/* Live Motion Toggle + SVG / PNG Format Toggle */}
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                {activeStyleDesc.animated && format === 'svg' && (
                  <button
                    type="button"
                    onClick={() => setLiveMotion((m) => !m)}
                    title="Toggle DiceBear 11.x built-in SVG animation"
                    style={{
                      padding: '2px 8px',
                      borderRadius: 6,
                      fontSize: 9.5,
                      fontWeight: 800,
                      fontFamily: 'monospace',
                      cursor: 'pointer',
                      background: liveMotion
                        ? 'rgba(16,185,129,0.22)'
                        : 'rgba(255,255,255,0.05)',
                      border: liveMotion
                        ? '1px solid rgba(52,211,153,0.55)'
                        : '1px solid rgba(255,255,255,0.14)',
                      color: liveMotion ? '#6ee7b7' : 'rgba(203,213,225,0.65)',
                    }}
                  >
                    ⚡ Motion {liveMotion ? 'ON' : 'OFF'}
                  </button>
                )}
                {(['svg', 'png'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setFormat(fmt)}
                    style={{
                      padding: '2px 7px',
                      borderRadius: 6,
                      fontSize: 9.5,
                      fontWeight: 800,
                      fontFamily: 'monospace',
                      textTransform: 'uppercase',
                      cursor: 'pointer',
                      background: format === fmt ? 'rgba(56,189,248,0.22)' : 'rgba(255,255,255,0.04)',
                      border:
                        format === fmt
                          ? '1px solid rgba(56,189,248,0.55)'
                          : '1px solid rgba(255,255,255,0.1)',
                      color: format === fmt ? '#bae6fd' : 'rgba(203,213,225,0.6)',
                    }}
                  >
                    {fmt}
                  </button>
                ))}
              </div>
            </div>

            {/* 4 Deterministic Live Edition Cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 7 }}>
              {editionPreviews.map((url, idx) => (
                <div
                  key={`${url}-${idx}`}
                  style={{
                    position: 'relative',
                    aspectRatio: '1 / 1',
                    borderRadius: 10,
                    overflow: 'hidden',
                    border: '1px solid rgba(168,85,247,0.32)',
                    background: 'rgba(15,23,42,0.8)',
                  }}
                >
                  <img
                    src={url}
                    alt={`Edition #${idx + 1}`}
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                  />
                  <span
                    style={{
                      position: 'absolute',
                      bottom: 4,
                      right: 4,
                      fontSize: 9,
                      fontFamily: 'monospace',
                      fontWeight: 800,
                      padding: '1px 5px',
                      borderRadius: 5,
                      background: 'rgba(5, 8, 16, 0.82)',
                      color: '#e2e8f0',
                      border: '1px solid rgba(255,255,255,0.14)',
                    }}
                  >
                    #{idx + 1}
                  </span>
                </div>
              ))}
            </div>

            {/* Seed Input + Shuffle + Backdrop Swatches */}
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 180px' }}>
                <input
                  value={seedPrefix}
                  onChange={(e) => {
                    setSeedPrefix(e.target.value);
                    setSeedNonce(0);
                  }}
                  placeholder="Collection seed prefix (e.g. lagos-tech-fest)"
                  style={{
                    flex: 1,
                    background: 'rgba(15, 23, 42, 0.72)',
                    border: '1px solid rgba(255,255,255,0.14)',
                    borderRadius: 8,
                    color: '#f8fafc',
                    fontSize: 11,
                    padding: '5px 8px',
                    outline: 'none',
                  }}
                />
                <button
                  type="button"
                  onClick={() => setSeedNonce((n) => n + 1)}
                  title="Generate fresh deterministic seeds"
                  style={{
                    background: 'rgba(168,85,247,0.18)',
                    border: '1px solid rgba(168,85,247,0.42)',
                    color: '#e9d5ff',
                    borderRadius: 8,
                    padding: '5px 9px',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  🎲 Shuffle
                </button>
              </div>

              {/* Backdrop Gradient Swatches */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                {DICEBEAR_PALETTES.map((pal) => {
                  const active = pal.id === activePalette.id;
                  return (
                    <button
                      key={pal.id}
                      type="button"
                      title={pal.label}
                      onClick={() => setPaletteId(pal.id)}
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: '50%',
                        background: pal.swatchCss,
                        border: active
                          ? '2px solid #f8fafc'
                          : '1px solid rgba(255,255,255,0.22)',
                        boxShadow: active ? '0 0 10px rgba(168,85,247,0.7)' : 'none',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    />
                  );
                })}
              </div>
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
                ? '1.5px dashed rgba(52, 211, 153, 0.9)'
                : '1.5px dashed rgba(168, 85, 247, 0.45)',
              background: dragActive
                ? 'rgba(16, 185, 129, 0.12)'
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
            <div style={{ fontSize: 12, fontWeight: 800, color: '#f8fafc' }}>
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
                background: 'rgba(52, 211, 153, 0.16)',
                border: '1px solid rgba(52, 211, 153, 0.42)',
                color: '#6ee7b7',
              }}
            >
              {uploadedAssets.length > 0 ? '+ Add More Images' : 'Browse Images / Collection'}
            </span>
          </div>

          {uploadError && (
            <div
              style={{
                fontSize: 11,
                color: '#fca5a5',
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
                  color: '#cbd5e1',
                }}
              >
                <span>
                  <strong style={{ color: '#6ee7b7' }}>✓ {uploadedAssets.length} hosted</strong> · Mapped 1:1 to minted editions (#1–#{uploadedAssets.length})
                </span>
                <button
                  type="button"
                  onClick={() => setUploadedAssets([])}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#fca5a5',
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Clear All
                </button>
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
                      border: '1px solid rgba(52, 211, 153, 0.42)',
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
                          color: '#6ee7b7',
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
                          background: 'rgba(15,23,42,0.85)',
                          color: '#fca5a5',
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

      {/* Inline Agentic Handoff Bar (Chat / Voice Stage only) */}
      {variant === 'inline' && onDispatchPrompt && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 8,
            paddingTop: 9,
            borderTop: '1px solid rgba(255, 255, 255, 0.09)',
          }}
        >
          <input
            value={inlineName}
            onChange={(e) => setInlineName(e.target.value)}
            placeholder="Collection / NFT Name (optional)"
            style={{
              flex: '1 1 150px',
              background: 'rgba(5, 8, 16, 0.72)',
              border: '1px solid rgba(255,255,255,0.14)',
              borderRadius: 9,
              color: '#f8fafc',
              fontSize: 11,
              padding: '6px 9px',
              outline: 'none',
            }}
          />
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ fontSize: 10, color: 'rgba(203,213,225,0.72)' }}>Editions:</span>
            <input
              type="number"
              min={1}
              max={10}
              value={inlineQty}
              onChange={(e) => setInlineQty(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
              style={{
                width: 52,
                background: 'rgba(5, 8, 16, 0.72)',
                border: '1px solid rgba(255,255,255,0.14)',
                borderRadius: 9,
                color: '#f8fafc',
                fontSize: 11,
                padding: '6px 7px',
                outline: 'none',
              }}
            />
          </div>

          <button
            type="button"
            disabled={uploading || (mode === 'upload' && uploadedAssets.length === 0)}
            onClick={handleDispatchLaunch}
            style={{
              background:
                uploading || (mode === 'upload' && uploadedAssets.length === 0)
                  ? 'rgba(148,163,184,0.16)'
                  : 'linear-gradient(135deg, rgba(168,85,247,0.88), rgba(56,189,248,0.82))',
              border: '1px solid rgba(216, 180, 254, 0.65)',
              color: '#ffffff',
              borderRadius: 9,
              padding: '7px 13px',
              fontSize: 11,
              fontWeight: 800,
              cursor:
                uploading || (mode === 'upload' && uploadedAssets.length === 0)
                  ? 'not-allowed'
                  : 'pointer',
              boxShadow: '0 4px 16px rgba(168,85,247,0.34)',
              whiteSpace: 'nowrap',
            }}
          >
            🚀 Launch &amp; Mint with Selected Art →
          </button>

          <button
            type="button"
            disabled={uploading || (mode === 'upload' && uploadedAssets.length === 0)}
            onClick={handleDispatchMintOnly}
            style={{
              background: 'rgba(16, 185, 129, 0.16)',
              border: '1px solid rgba(16, 185, 129, 0.44)',
              color: '#6ee7b7',
              borderRadius: 9,
              padding: '7px 11px',
              fontSize: 11,
              fontWeight: 700,
              cursor:
                uploading || (mode === 'upload' && uploadedAssets.length === 0)
                  ? 'not-allowed'
                  : 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            ✨ Mint Only
          </button>
        </div>
      )}
    </div>
  );
}
