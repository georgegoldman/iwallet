'use client';

import React, { useEffect, useState } from 'react';
import NftArtStudioCard from '../NftArtStudioCard';
import OnChainEChartsLineCard, {
  type EChartsLineChartSpecClient,
} from '../OnChainEChartsLineCard';
import {
  formatProjectUrlHost,
  normalizeClientProjectUrl,
  resolveDiceBearDisplayUrl,
  type NftArtStudioPayloadClient,
  type NftArtworkSelection,
  type NftTemplateKindClient,
} from '../../lib/dicebearCatalog';
import {
  getByA2UIPath,
  isA2UIPathRef,
  type A2UIActionDescriptor,
  type A2UINftCollectionChoiceItemClient,
  type A2UINftMarketplaceCollectionItemClient,
  type A2UINftMarketplaceListingItemClient,
} from '../../lib/a2ui';

export interface A2UICatalogRenderContext {
  dataModel: Record<string, unknown>;
  isMobile: boolean;
  isActiveSurface: boolean;
  /** True when rendered inside the unified A2UI portal modal (avoids nested modals & outer card chrome). */
  inModal?: boolean;
  /** True when the user explicitly deselected auto-picked collection avatars in this surface. */
  autoPickDismissed?: boolean;
  onAutoPickDismissedChange?: (dismissed: boolean) => void;
  busyAction: string | null;
  onUpdatePath: (pathStr: string, value: unknown) => void;
  onDispatchAction: (action: A2UIActionDescriptor) => void;
  onUserActivate?: () => void;
  onNftArtworkSelectionChange?: (selection: NftArtworkSelection) => void;
}

export type A2UICatalogComponent = (
  props: Record<string, unknown>,
  children: React.ReactNode,
  ctx: A2UICatalogRenderContext
) => React.ReactNode;

const baseInputStyle: React.CSSProperties = {
  width: '100%',
  background: '#111111',
  border: '1px solid rgba(255, 255, 255, 0.09)',
  borderRadius: 6,
  color: '#f5f5f5',
  fontSize: 12.5,
  padding: '8px 10px',
  outline: 'none',
  fontFamily: 'inherit',
  transition: 'border-color 0.15s ease',
};

const labelStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  fontSize: 11.5,
  fontWeight: 500,
  color: '#737373',
  marginBottom: 5,
};

function sanitizeExternalHref(raw?: unknown): string | null {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    return null;
  }
  return null;
}

/**
 * Trusted, allowlisted `iwallet.v1` A2UI v1.0 Component Catalog.
 * Strictly inherits the minimalist matte obsidian + Vermilion (`P50–P700`) design tokens.
 * No raw HTML or executable strings are ever accepted.
 */
export const IWALLET_A2UI_CATALOG: Record<string, A2UICatalogComponent> = {
  Card: (props, children, ctx) => (
    <div
      data-a2ui-node="Card"
      data-interactive-chart="true"
      style={{
        width: '100%',
        borderRadius: props.variant === 'nested' ? 8 : 12,
        background: props.variant === 'nested' ? 'rgba(255, 255, 255, 0.025)' : '#0d0d0d',
        border: '1px solid rgba(255, 255, 255, 0.1)',
        padding: ctx.isMobile ? 12 : 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        color: '#f5f5f5',
      }}
    >
      {children}
    </div>
  ),

  Stack: (props, children) => (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: typeof props.gap === 'number' ? props.gap : 10,
        width: '100%',
      }}
    >
      {children}
    </div>
  ),

  Row: (props, children) => {
    const justifyMap: Record<string, React.CSSProperties['justifyContent']> = {
      start: 'flex-start',
      between: 'space-between',
      end: 'flex-end',
      center: 'center',
    };
    const alignMap: Record<string, React.CSSProperties['alignItems']> = {
      start: 'flex-start',
      center: 'center',
      end: 'flex-end',
      stretch: 'stretch',
    };
    return (
      <div
        style={{
          display: 'flex',
          alignItems: alignMap[String(props.align || 'center')] || 'center',
          justifyContent: justifyMap[String(props.justify || 'start')] || 'flex-start',
          gap: typeof props.gap === 'number' ? props.gap : 8,
          flexWrap: props.wrap !== false ? 'wrap' : 'nowrap',
        }}
      >
        {children}
      </div>
    );
  },

  Grid: (props, children, ctx) => {
    const cols = ctx.isMobile ? 1 : Math.max(1, Math.min(4, Number(props.columns) || 2));
    return (
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          gap: typeof props.gap === 'number' ? props.gap : 10,
          width: '100%',
        }}
      >
        {children}
      </div>
    );
  },

  Heading: (props) => {
    const level = Math.max(1, Math.min(4, Number(props.level) || 3));
    const size = level === 1 ? 18 : level === 2 ? 16 : level === 3 ? 14.5 : 13;
    return (
      <div
        role="heading"
        aria-level={level}
        style={{
          margin: 0,
          fontSize: size,
          fontWeight: 600,
          letterSpacing: '-0.015em',
          color: '#f5f5f5',
          lineHeight: 1.3,
        }}
      >
        {String(props.text || '')}
      </div>
    );
  },

  Text: (props) => {
    const tone = String(props.tone || 'default');
    const color =
      tone === 'muted'
        ? '#a3a3a3'
        : tone === 'subtle'
          ? '#737373'
          : tone === 'brand'
            ? 'var(--iw-p100, #ffa88c)'
            : '#e5e5e5';
    return (
      <div
        style={{
          fontSize: tone === 'subtle' ? 11 : 12.5,
          lineHeight: 1.5,
          color,
        }}
      >
        {String(props.text || '')}
      </div>
    );
  },

  Badge: (props) => {
    const tone = String(props.tone || 'neutral');
    const isBrand = tone === 'brand';
    const isSuccess = tone === 'success';
    return (
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          padding: '2px 8px',
          borderRadius: 3,
          fontSize: 10,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          letterSpacing: '0.07em',
          textTransform: 'uppercase',
          fontWeight: 600,
          background: isBrand
            ? 'var(--iw-p700, #1c0600)'
            : isSuccess
              ? 'rgba(16, 185, 129, 0.12)'
              : 'rgba(255, 255, 255, 0.05)',
          border: isBrand
            ? '1px solid rgba(251, 52, 1, 0.42)'
            : isSuccess
              ? '1px solid rgba(16, 185, 129, 0.36)'
              : '1px solid rgba(255, 255, 255, 0.12)',
          color: isBrand
            ? 'var(--iw-p100, #ffa88c)'
            : isSuccess
              ? '#6ee7b7'
              : '#d4d4d4',
          whiteSpace: 'nowrap',
        }}
      >
        {String(props.label || '')}
      </span>
    );
  },

  Divider: () => (
    <div
      style={{
        width: '100%',
        height: 1,
        background: 'rgba(255, 255, 255, 0.08)',
      }}
    />
  ),

  Alert: (props) => {
    const tone = String(props.tone || 'info');
    const borderColor =
      tone === 'error'
        ? 'rgba(239, 68, 68, 0.5)'
        : tone === 'success'
          ? 'rgba(16, 185, 129, 0.45)'
          : 'rgba(251, 52, 1, 0.45)';
    const textColor =
      tone === 'error' ? '#fca5a5' : tone === 'success' ? '#6ee7b7' : '#ffefe9';
    return (
      <div
        role="status"
        style={{
          borderLeft: `2px solid ${borderColor}`,
          background: 'rgba(255, 255, 255, 0.025)',
          padding: '8px 12px',
          fontSize: 12,
          color: textColor,
          lineHeight: 1.5,
        }}
      >
        {String(props.text || '')}
      </div>
    );
  },

  KeyValueList: (props) => {
    const items = Array.isArray(props.items)
      ? (props.items as Array<{ label?: string; value?: unknown }>)
      : [];
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {items.map((item, idx) => (
          <div
            key={idx}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              gap: 12,
              fontSize: 12,
              paddingBottom: 6,
              borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
            }}
          >
            <span style={{ color: '#8a8a8a' }}>{String(item.label || '')}</span>
            <span style={{ color: '#f5f5f5', fontWeight: 500, textAlign: 'right' }}>
              {String(item.value ?? '')}
            </span>
          </div>
        ))}
      </div>
    );
  },

  Link: (props) => {
    const safeHref = sanitizeExternalHref(props.href);
    if (!safeHref) return null;
    return (
      <a
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        style={{
          color: 'var(--iw-p200, #ff6d42)',
          fontSize: 12,
          textDecoration: 'underline',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
        }}
      >
        {String(props.label || safeHref)} ↗
      </a>
    );
  },

  TextInput: (props, _children, ctx) => {
    const bindPath = isA2UIPathRef(props.bind) ? props.bind['@path'] : '';
    const rawVal = bindPath ? getByA2UIPath(ctx.dataModel, bindPath) : props.value;
    const strVal = rawVal === undefined || rawVal === null ? '' : String(rawVal);
    const isUrlField = props.inputType === 'url';
    const normalizedUrl = isUrlField ? normalizeClientProjectUrl(strVal) : '';
    const invalidUrlDraft = isUrlField && Boolean(strVal.trim() && !normalizedUrl);

    return (
      <div style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
        {props.label ? (
          <label style={labelStyle}>
            <span>
              {String(props.label)}
              {props.required ? <span style={{ color: 'var(--iw-p300, #fb3401)' }}> *</span> : null}
            </span>
            {isUrlField && normalizedUrl ? (
              <span style={{ color: 'var(--iw-p100, #ffa88c)', textTransform: 'none', letterSpacing: 0 }}>
                ✓ {formatProjectUrlHost(normalizedUrl)}
              </span>
            ) : null}
          </label>
        ) : null}
        <input
          type={isUrlField ? 'url' : 'text'}
          value={strVal}
          disabled={Boolean(ctx.busyAction)}
          placeholder={typeof props.placeholder === 'string' ? props.placeholder : ''}
          onChange={(e) => {
            if (bindPath) ctx.onUpdatePath(bindPath, e.target.value);
          }}
          style={{
            ...baseInputStyle,
            borderColor: invalidUrlDraft
              ? 'rgba(251, 52, 1, 0.72)'
              : isUrlField && normalizedUrl
                ? 'rgba(251, 52, 1, 0.42)'
                : 'rgba(255, 255, 255, 0.14)',
          }}
        />
        {invalidUrlDraft ? (
          <span style={{ fontSize: 10.5, color: 'var(--iw-p100, #ffa88c)', marginTop: 4 }}>
            Enter a public domain or HTTPS URL (e.g. https://acme.xyz or mydao.org).
          </span>
        ) : props.helperText ? (
          <span style={{ fontSize: 10.5, color: '#737373', marginTop: 4 }}>
            {String(props.helperText)}
          </span>
        ) : null}
      </div>
    );
  },

  NumberInput: (props, _children, ctx) => {
    const bindPath = isA2UIPathRef(props.bind) ? props.bind['@path'] : '';
    const rawVal = bindPath ? getByA2UIPath(ctx.dataModel, bindPath) : props.value;
    const strVal = rawVal === undefined || rawVal === null ? '' : String(rawVal);

    return (
      <div style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
        {props.label ? <label style={labelStyle}>{String(props.label)}</label> : null}
        <input
          type="number"
          value={strVal}
          disabled={Boolean(ctx.busyAction)}
          min={typeof props.min === 'number' ? props.min : undefined}
          max={typeof props.max === 'number' ? props.max : undefined}
          step={typeof props.step === 'number' ? props.step : 'any'}
          onChange={(e) => {
            if (!bindPath) return;
            const v = e.target.value;
            if (v === '') {
              ctx.onUpdatePath(bindPath, '');
              return;
            }
            const parsed = Number(v);
            ctx.onUpdatePath(bindPath, Number.isFinite(parsed) ? parsed : v);
          }}
          style={baseInputStyle}
        />
      </div>
    );
  },

  Select: (props, _children, ctx) => {
    const bindPath = isA2UIPathRef(props.bind) ? props.bind['@path'] : '';
    const rawVal = bindPath ? getByA2UIPath(ctx.dataModel, bindPath) : props.value;
    const strVal = rawVal === undefined || rawVal === null ? '' : String(rawVal);
    const options = Array.isArray(props.options)
      ? (props.options as Array<{ value: string; label: string }>)
      : [];

    return (
      <div style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
        {props.label ? <label style={labelStyle}>{String(props.label)}</label> : null}
        <select
          value={strVal}
          disabled={Boolean(ctx.busyAction)}
          onChange={(e) => {
            if (bindPath) ctx.onUpdatePath(bindPath, e.target.value);
          }}
          style={{ ...baseInputStyle, cursor: 'pointer' }}
        >
          {options.map((opt) => (
            <option key={opt.value} value={opt.value} style={{ background: '#0e0e0e', color: '#f5f5f5' }}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>
    );
  },

  Toggle: (props, _children, ctx) => {
    const bindPath = isA2UIPathRef(props.bind) ? props.bind['@path'] : '';
    const checked = Boolean(bindPath ? getByA2UIPath(ctx.dataModel, bindPath) : props.value);
    return (
      <label
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          fontSize: 12,
          color: '#d4d4d4',
          cursor: ctx.busyAction ? 'not-allowed' : 'pointer',
          userSelect: 'none',
        }}
      >
        <input
          type="checkbox"
          checked={checked}
          disabled={Boolean(ctx.busyAction)}
          onChange={(e) => {
            if (bindPath) ctx.onUpdatePath(bindPath, e.target.checked);
          }}
          style={{ accentColor: '#fb3401', width: 15, height: 15, cursor: 'pointer' }}
        />
        <span>{String(props.label || '')}</span>
      </label>
    );
  },

  Button: (props, _children, ctx) => {
    const variant = String(props.variant || 'secondary');
    const action =
      props.action && typeof props.action === 'object'
        ? (props.action as A2UIActionDescriptor)
        : null;
    const isBusy = Boolean(ctx.busyAction && action && ctx.busyAction === action.name);
    const disabled = Boolean(ctx.busyAction || props.disabled);

    const isPrimary = variant === 'primary';
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (action && !disabled) {
            ctx.onDispatchAction(action);
          }
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          minHeight: 36,
          padding: '8px 16px',
          borderRadius: 4,
          fontSize: 12.5,
          fontWeight: 500,
          letterSpacing: '-0.01em',
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled && !isBusy ? 0.55 : 1,
          background: isPrimary ? 'var(--iw-p400, #d42b00)' : 'rgba(255, 255, 255, 0.05)',
          border: isPrimary
            ? '1px solid var(--iw-p400, #d42b00)'
            : '1px solid rgba(255, 255, 255, 0.14)',
          color: isPrimary ? '#ffffff' : '#e5e5e5',
          transition: 'background 0.15s ease, border-color 0.15s ease',
        }}
      >
        {isBusy ? 'Submitting on Sui…' : String(props.label || 'Submit')}
      </button>
    );
  },

  // Trusted iWallet hybrid custom domain widgets
  'iwallet:NftPicturePicker': (props, _children, ctx) => {
    const studioPayload = (props.studioPayload || null) as NftArtStudioPayloadClient | null;
    const bindArtPath = isA2UIPathRef(props.bindArtwork) ? props.bindArtwork['@path'] : 'artwork';
    const bindQtyPath = isA2UIPathRef(props.bindQuantity) ? props.bindQuantity['@path'] : '';
    const bindNamePath = isA2UIPathRef(props.bindCollectionName)
      ? props.bindCollectionName['@path']
      : '';
    const bindTplPath = isA2UIPathRef(props.bindTemplateKind)
      ? props.bindTemplateKind['@path']
      : '';

    const boundQtyRaw = bindQtyPath ? Number(getByA2UIPath(ctx.dataModel, bindQtyPath)) : undefined;
    const boundQty =
      typeof boundQtyRaw === 'number' && Number.isFinite(boundQtyRaw) && boundQtyRaw >= 1
        ? Math.min(10, Math.floor(boundQtyRaw))
        : undefined;
    const boundName = bindNamePath ? String(getByA2UIPath(ctx.dataModel, bindNamePath) || '') : '';
    const boundTpl = bindTplPath
      ? (String(getByA2UIPath(ctx.dataModel, bindTplPath) || '') as NftTemplateKindClient)
      : undefined;
    const boundArtworkRaw = getByA2UIPath(ctx.dataModel, bindArtPath);
    const boundArtwork =
      boundArtworkRaw && typeof boundArtworkRaw === 'object' && !Array.isArray(boundArtworkRaw)
        ? (boundArtworkRaw as Record<string, unknown>)
        : null;

    const hydratedPayload: NftArtStudioPayloadClient | null = studioPayload
      ? {
          ...studioPayload,
          ...(boundArtwork?.mode === 'upload' || boundArtwork?.mode === 'dicebear'
            ? { mode: boundArtwork.mode }
            : {}),
          ...(!studioPayload.lockedCollectionStyle &&
          typeof boundArtwork?.dicebearStyle === 'string' &&
          boundArtwork.dicebearStyle.trim()
            ? { selectedStyle: boundArtwork.dicebearStyle.trim() as NftArtStudioPayloadClient['selectedStyle'] }
            : {}),
          ...(typeof boundArtwork?.dicebearPaletteId === 'string' &&
          boundArtwork.dicebearPaletteId.trim()
            ? { selectedPaletteId: boundArtwork.dicebearPaletteId.trim() }
            : {}),
          ...(typeof boundArtwork?.dicebearSeedPrefix === 'string' &&
          boundArtwork.dicebearSeedPrefix.trim()
            ? { seedPrefix: boundArtwork.dicebearSeedPrefix.trim() }
            : {}),
          ...(boundArtwork?.dicebearFormat === 'png' || boundArtwork?.dicebearFormat === 'svg'
            ? { format: boundArtwork.dicebearFormat }
            : {}),
          ...(typeof boundArtwork?.dicebearAnimated === 'boolean'
            ? { animated: boundArtwork.dicebearAnimated }
            : {}),
          ...(Array.isArray(boundArtwork?.customImageUrls) && boundArtwork.customImageUrls.length > 0
            ? {
                customImageUrls: boundArtwork.customImageUrls.filter(
                  (u): u is string => typeof u === 'string' && Boolean(u.trim())
                ),
              }
            : {}),
        }
      : null;

    const initialSelectedSeeds = Array.isArray(boundArtwork?.dicebearEditionSeeds)
      ? boundArtwork.dicebearEditionSeeds.filter((s): s is string => typeof s === 'string' && Boolean(s.trim()))
      : undefined;
    const initialSelectedUploadUrls =
      boundArtwork?.mode === 'upload' && Array.isArray(boundArtwork?.customImageUrls)
        ? boundArtwork.customImageUrls.filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u.trim()))
        : undefined;

    return (
      <NftArtStudioCard
        variant="embedded"
        inModal={Boolean(ctx.inModal)}
        autoPickDismissed={Boolean(ctx.autoPickDismissed)}
        onAutoPickDismissedChange={ctx.onAutoPickDismissedChange}
        initialPayload={hydratedPayload}
        initialSelectedSeeds={initialSelectedSeeds}
        initialSelectedUploadUrls={initialSelectedUploadUrls}
        templateKind={boundTpl || studioPayload?.templateKind}
        collectionName={
          studioPayload?.lockedCollectionStyle
            ? studioPayload.lockedCollectionName || studioPayload.collectionName
            : boundName || studioPayload?.collectionName
        }
        mintQuantity={boundQty}
        onMintQuantityChange={
          bindQtyPath ? (q) => ctx.onUpdatePath(bindQtyPath, q) : undefined
        }
        showProjectUrlInput={false}
        isMobile={ctx.isMobile}
        isActiveSessionCard={ctx.isActiveSurface}
        onUserActivate={ctx.onUserActivate}
        onSelectionChange={(selection) => {
          const customImageUrls =
            selection.mode === 'upload'
              ? (selection.selectedCustomImageUrls && selection.selectedCustomImageUrls.length > 0
                  ? selection.selectedCustomImageUrls
                  : selection.uploadedAssets.map((a) => a.url)
                ).filter(Boolean)
              : [];
          ctx.onUpdatePath(bindArtPath, {
            mode: selection.mode,
            collectionName: selection.collectionName || null,
            templateKind: selection.templateKind || null,
            dicebearStyle: selection.dicebearStyle,
            dicebearCategory: selection.dicebearCategory,
            dicebearSeedPrefix: selection.dicebearSeedPrefix,
            ...(selection.dicebearEditionSeeds?.length
              ? { dicebearEditionSeeds: selection.dicebearEditionSeeds }
              : {}),
            dicebearPaletteId: selection.dicebearPaletteId,
            dicebearBackground: selection.dicebearBackground,
            dicebearFormat: selection.dicebearFormat,
            dicebearAnimated: selection.dicebearAnimated,
            ...(selection.expressionPreset ? { expressionPreset: selection.expressionPreset } : {}),
            ...(selection.expressionMotion ? { expressionMotion: selection.expressionMotion } : {}),
            ...(typeof selection.expressionSpeed === 'number'
              ? { expressionSpeed: selection.expressionSpeed }
              : {}),
            ...(selection.expressionCustomFrames?.length
              ? { expressionCustomFrames: selection.expressionCustomFrames }
              : {}),
            ...(customImageUrls.length > 0 ? { customImageUrls } : {}),
          });

          const formProjectUrl = normalizeClientProjectUrl(
            String(getByA2UIPath(ctx.dataModel, 'form.projectUrl') || '')
          );
          ctx.onNftArtworkSelectionChange?.({
            ...selection,
            ...(formProjectUrl ? { projectUrl: formProjectUrl } : {}),
          });
        }}
      />
    );
  },

  'iwallet:NftCollectionChooser': (props, _children, ctx) => {
    const rawCollections = Array.isArray(props.collections)
      ? (props.collections as A2UINftCollectionChoiceItemClient[])
      : [];
    const qtyRaw = Number(props.quantity ?? ctx.dataModel.quantity ?? 1);
    const quantity = Number.isFinite(qtyRaw) && qtyRaw >= 1 ? Math.min(10, Math.floor(qtyRaw)) : 1;
    const draftName =
      typeof props.draftName === 'string' && props.draftName.trim()
        ? props.draftName.trim()
        : typeof ctx.dataModel.draftName === 'string' && ctx.dataModel.draftName.trim()
          ? ctx.dataModel.draftName.trim()
          : undefined;
    return (
      <NftCollectionChooserWidget
        collections={rawCollections}
        quantity={quantity}
        draftName={draftName}
        isMobile={ctx.isMobile}
        busyAction={ctx.busyAction}
        onDispatchAction={ctx.onDispatchAction}
      />
    );
  },

  'iwallet:NftMarketplaceBrowser': (props, _children, ctx) => {
    const rawListings = Array.isArray(props.listings)
      ? (props.listings as A2UINftMarketplaceListingItemClient[])
      : [];
    const rawCollections = Array.isArray(props.collections)
      ? (props.collections as A2UINftMarketplaceCollectionItemClient[])
      : [];
    return (
      <NftMarketplaceBrowserWidget
        listings={rawListings}
        collections={rawCollections}
        isMobile={ctx.isMobile}
        busyAction={ctx.busyAction}
        onDispatchAction={ctx.onDispatchAction}
      />
    );
  },

  'iwallet:MarketChart': (props, _children, ctx) => {
    const spec = props.spec as EChartsLineChartSpecClient | undefined;
    if (!spec || spec.kind !== 'echarts_line_chart') return null;
    return <OnChainEChartsLineCard spec={spec} isMobile={ctx.isMobile} />;
  },
};

function NftCollectionChooserWidget({
  collections,
  quantity,
  draftName,
  isMobile,
  busyAction,
  onDispatchAction,
}: {
  collections: A2UINftCollectionChoiceItemClient[];
  quantity: number;
  draftName?: string;
  isMobile: boolean;
  busyAction: string | null;
  onDispatchAction: (action: A2UIActionDescriptor) => void;
}) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);

  useEffect(() => {
    if (!busyAction) {
      setActiveKey(null);
    }
  }, [busyAction]);

  const disabledAll = Boolean(busyAction);
  const mintActionLabel = quantity > 1 ? `Mint ${quantity}` : 'Mint';

  return (
    <div
      style={{
        width: '100%',
        maxWidth: 520,
        borderRadius: 10,
        background: 'rgba(255, 255, 255, 0.03)',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        overflow: 'hidden',
        color: '#f5f5f5',
      }}
    >
      <div
        style={{
          maxHeight: 320,
          overflowY: 'auto',
        }}
      >
        {collections.map((item, idx) => {
          const isSoldOut = item.maxSupply > 0 && item.mintedCount >= item.maxSupply;
          const isUnavailable = isSoldOut || Boolean(item.mintPaused);
          const isRowLoading =
            activeKey === item.collectionId && busyAction === 'nft.select_collection';
          const isHovered = hoveredKey === item.collectionId && !isUnavailable && !disabledAll;
          const supplyLabel =
            item.maxSupply > 0
              ? `${item.mintedCount} / ${item.maxSupply}`
              : `${item.mintedCount} minted`;
          const accessLabel =
            item.mintAccess === 'private'
              ? 'Private'
              : item.mintAccess === 'policy_gated'
                ? 'Policy-gated'
                : item.mintAccess === 'community'
                  ? 'Community'
                  : undefined;
          const metaText = [accessLabel, item.styleLabel, supplyLabel].filter(Boolean).join(' · ');
          const initialLetter = (item.name || 'N').trim().charAt(0).toUpperCase();

          return (
            <button
              key={item.collectionId}
              type="button"
              disabled={disabledAll || isUnavailable}
              onMouseEnter={() => setHoveredKey(item.collectionId)}
              onMouseLeave={() => setHoveredKey((k) => (k === item.collectionId ? null : k))}
              onClick={() => {
                if (disabledAll || isUnavailable) return;
                setActiveKey(item.collectionId);
                onDispatchAction({
                  name: 'nft.select_collection',
                  payload: {
                    collectionRef: item.collectionId,
                    collectionName: item.name,
                  },
                });
              }}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: isMobile ? '9px 10px' : '10px 12px',
                background: isHovered ? 'rgba(255, 255, 255, 0.04)' : 'transparent',
                border: 'none',
                borderTop: idx > 0 ? '1px solid rgba(255, 255, 255, 0.06)' : 'none',
                cursor: disabledAll || isUnavailable ? 'not-allowed' : 'pointer',
                opacity: isUnavailable ? 0.5 : disabledAll && !isRowLoading ? 0.6 : 1,
                textAlign: 'left',
                transition: 'background 0.14s ease',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                <div
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 7,
                    overflow: 'hidden',
                    background: '#111111',
                    border: '1px solid rgba(255, 255, 255, 0.1)',
                    flexShrink: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 13,
                    fontWeight: 500,
                    color: '#a3a3a3',
                  }}
                >
                  {item.imageUrl ? (
                    <img
                      src={item.imageUrl}
                      alt=""
                      loading="lazy"
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                    />
                  ) : (
                    initialLetter
                  )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                  <span
                    style={{
                      fontSize: 13,
                      fontWeight: 500,
                      color: '#f5f5f5',
                      letterSpacing: '-0.01em',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {item.name}
                  </span>
                  {metaText ? (
                    <span
                      style={{
                        fontSize: 11.5,
                        color: '#737373',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {metaText}
                    </span>
                  ) : null}
                </div>
              </div>

              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 12,
                  fontWeight: 500,
                  color: isUnavailable
                    ? '#525252'
                    : isRowLoading || isHovered
                      ? '#f5f5f5'
                      : '#a3a3a3',
                  flexShrink: 0,
                  transition: 'color 0.14s ease',
                }}
              >
                {isSoldOut
                  ? 'Sold out'
                  : item.mintPaused
                    ? 'Paused'
                    : isRowLoading
                      ? 'Opening…'
                      : mintActionLabel}
                {!isUnavailable && !isRowLoading && (
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M9 18l6-6-6-6" />
                  </svg>
                )}
              </span>
            </button>
          );
        })}
      </div>

      {/* Create New Collection Row */}
      <button
        type="button"
        disabled={disabledAll}
        onMouseEnter={() => setHoveredKey('__new__')}
        onMouseLeave={() => setHoveredKey((k) => (k === '__new__' ? null : k))}
        onClick={() => {
          if (disabledAll) return;
          setActiveKey('__new__');
          onDispatchAction({
            name: 'nft.open_launch_studio',
            payload: {
              ...(draftName ? { collectionName: draftName } : {}),
            },
          });
        }}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: isMobile ? '9px 10px' : '10px 12px',
          background:
            hoveredKey === '__new__' && !disabledAll
              ? 'rgba(255, 255, 255, 0.04)'
              : 'rgba(255, 255, 255, 0.015)',
          border: 'none',
          borderTop: '1px solid rgba(255, 255, 255, 0.08)',
          cursor: disabledAll ? 'not-allowed' : 'pointer',
          opacity:
            disabledAll && !(activeKey === '__new__' && busyAction === 'nft.open_launch_studio')
              ? 0.6
              : 1,
          textAlign: 'left',
          transition: 'background 0.14s ease',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: 7,
              background: 'rgba(255, 255, 255, 0.02)',
              border: '1px dashed rgba(255, 255, 255, 0.16)',
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: hoveredKey === '__new__' ? '#f5f5f5' : '#a3a3a3',
              transition: 'color 0.14s ease',
            }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
            <span
              style={{
                fontSize: 13,
                fontWeight: 500,
                color: '#f5f5f5',
                letterSpacing: '-0.01em',
              }}
            >
              New collection
            </span>
            <span
              style={{
                fontSize: 11.5,
                color: '#737373',
              }}
            >
              Deploy a new NFT collection
            </span>
          </div>
        </div>

        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 12,
            fontWeight: 500,
            color:
              (activeKey === '__new__' && busyAction === 'nft.open_launch_studio') ||
              hoveredKey === '__new__'
                ? '#f5f5f5'
                : '#a3a3a3',
            flexShrink: 0,
            transition: 'color 0.14s ease',
          }}
        >
          {activeKey === '__new__' && busyAction === 'nft.open_launch_studio'
            ? 'Opening…'
            : 'Create'}
          {!(activeKey === '__new__' && busyAction === 'nft.open_launch_studio') && (
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M9 18l6-6-6-6" />
            </svg>
          )}
        </span>
      </button>
    </div>
  );
}

function NftMarketplaceBrowserWidget({
  listings,
  collections,
  isMobile,
  busyAction,
  onDispatchAction,
}: {
  listings: A2UINftMarketplaceListingItemClient[];
  collections: A2UINftMarketplaceCollectionItemClient[];
  isMobile: boolean;
  busyAction: string | null;
  onDispatchAction: (action: A2UIActionDescriptor) => void;
}) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);

  useEffect(() => {
    if (!busyAction) {
      setActiveKey(null);
    }
  }, [busyAction]);

  const disabledAll = Boolean(busyAction);

  return (
    <div
      style={{
        width: '100%',
        maxWidth: 540,
        borderRadius: 10,
        background: 'rgba(255, 255, 255, 0.03)',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        overflow: 'hidden',
        color: '#f5f5f5',
      }}
    >
      {/* Section 1: Listed Kiosk NFTs for Sale */}
      {listings.length > 0 && (
        <div>
          <div
            style={{
              padding: '7px 12px',
              fontSize: 10.5,
              fontWeight: 600,
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
              color: '#86efac',
              background: 'rgba(16, 185, 129, 0.06)',
              borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
            }}
          >
            Listed to Buy ({listings.length})
          </div>
          <div style={{ maxHeight: 220, overflowY: 'auto' }}>
            {listings.map((item, idx) => {
              const rowKey = `buy:${item.nftId}`;
              const isRowLoading =
                activeKey === rowKey && busyAction === 'nft.purchase_listing';
              const isHovered = hoveredKey === rowKey && !disabledAll;
              const initialLetter = (item.name || 'N').trim().charAt(0).toUpperCase();
              const imgSrc = item.imageUrl ? resolveDiceBearDisplayUrl(item.imageUrl) : '';
              const priceLabel = `${item.priceSui} SUI`;
              const metaParts = [
                item.collectionName,
                item.priceUsd && item.priceUsd > 0 ? `~$${item.priceUsd}` : null,
                typeof item.royaltyPct === 'number' && item.royaltyPct > 0
                  ? `${item.royaltyPct}% royalty`
                  : null,
              ].filter(Boolean);

              return (
                <button
                  key={item.nftId}
                  type="button"
                  disabled={disabledAll}
                  onMouseEnter={() => setHoveredKey(rowKey)}
                  onMouseLeave={() => setHoveredKey((k) => (k === rowKey ? null : k))}
                  onClick={() => {
                    if (disabledAll) return;
                    setActiveKey(rowKey);
                    onDispatchAction({
                      name: 'nft.purchase_listing',
                      payload: {
                        nftRef: item.nftId,
                        nftName: item.name,
                        priceSui: item.priceSui,
                      },
                    });
                  }}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    padding: isMobile ? '9px 10px' : '10px 12px',
                    background: isHovered ? 'rgba(255, 255, 255, 0.04)' : 'transparent',
                    border: 'none',
                    borderTop: idx > 0 ? '1px solid rgba(255, 255, 255, 0.06)' : 'none',
                    cursor: disabledAll ? 'not-allowed' : 'pointer',
                    opacity: disabledAll && !isRowLoading ? 0.6 : 1,
                    textAlign: 'left',
                    transition: 'background 0.14s ease',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        width: 36,
                        height: 36,
                        borderRadius: 7,
                        overflow: 'hidden',
                        background: '#111111',
                        border: '1px solid rgba(16, 185, 129, 0.25)',
                        flexShrink: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 13,
                        fontWeight: 500,
                        color: '#a3a3a3',
                      }}
                    >
                      {imgSrc ? (
                        <img
                          src={imgSrc}
                          alt=""
                          loading="lazy"
                          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                        />
                      ) : (
                        initialLetter
                      )}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                      <span
                        style={{
                          fontSize: 13,
                          fontWeight: 500,
                          color: '#f5f5f5',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {item.name}
                      </span>
                      <span
                        style={{
                          fontSize: 11.5,
                          color: '#737373',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {metaParts.join(' · ')}
                      </span>
                    </div>
                  </div>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      fontSize: 12,
                      fontWeight: 600,
                      padding: '4px 9px',
                      borderRadius: 7,
                      background: 'rgba(16, 185, 129, 0.16)',
                      border: '1px solid rgba(16, 185, 129, 0.4)',
                      color: '#6ee7b7',
                      flexShrink: 0,
                    }}
                  >
                    {isRowLoading ? 'Buying…' : `Buy · ${priceLabel}`}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Section 2: Collections Open to Mint (Community & Policy-Gated) */}
      {collections.length > 0 && (
        <div
          style={{
            borderTop: listings.length > 0 ? '1px solid rgba(255, 255, 255, 0.08)' : 'none',
          }}
        >
          <div
            style={{
              padding: '7px 12px',
              fontSize: 10.5,
              fontWeight: 600,
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
              color: '#a3a3a3',
              background: 'rgba(255, 255, 255, 0.02)',
              borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
            }}
          >
            Collections Open to Mint ({collections.length})
          </div>
          <div style={{ maxHeight: 340, overflowY: 'auto' }}>
            {collections.map((item, idx) => {
              const rowKey = `mint:${item.collectionId}`;
              const isSoldOut = Boolean(item.soldOut) || (item.maxSupply > 0 && item.mintedCount >= item.maxSupply);
              const isPolicyBlocked =
                !item.isMine &&
                item.mintAccess === 'policy_gated' &&
                item.viewerCanMintNow === false &&
                item.viewerCanMintWithCode === false;
              const isUnavailable =
                isSoldOut ||
                (!item.isMine && item.mintAccess === 'private') ||
                (!item.isMine && Boolean(item.mintPaused)) ||
                (!item.isMine && !item.publicMintOpen && !item.policyGatedOpen) ||
                isPolicyBlocked;
              const isRowLoading =
                activeKey === rowKey && busyAction === 'nft.select_collection';
              const isHovered = hoveredKey === rowKey && !isUnavailable && !disabledAll;
              const initialLetter = (item.name || 'C').trim().charAt(0).toUpperCase();
              const imgSrc = item.imageUrl ? resolveDiceBearDisplayUrl(item.imageUrl) : '';
              const supplyLabel =
                item.maxSupply > 0
                  ? `${item.mintedCount} / ${item.maxSupply}`
                  : `${item.mintedCount} minted`;
              const priceLabel = item.isMine
                ? 'Free (Yours)'
                : item.mintPriceSui > 0
                  ? `${item.mintPriceSui} SUI`
                  : 'Free';
              const creatorLabel = item.isMine
                ? 'by You'
                : item.creatorHandle
                  ? `by ${item.creatorHandle}`
                  : null;
              const metaText = [creatorLabel, priceLabel, supplyLabel].filter(Boolean).join(' · ');

              const accessBadge =
                item.mintAccess === 'policy_gated'
                  ? {
                      label: 'Policy-gated',
                      bg: 'rgba(139, 92, 246, 0.16)',
                      border: 'rgba(167, 139, 250, 0.38)',
                      color: '#ddd6fe',
                    }
                  : item.mintAccess === 'private'
                    ? {
                        label: 'Private',
                        bg: 'rgba(148, 163, 184, 0.14)',
                        border: 'rgba(148, 163, 184, 0.32)',
                        color: '#cbd5e1',
                      }
                    : {
                        label: 'Community',
                        bg: 'rgba(16, 185, 129, 0.14)',
                        border: 'rgba(16, 185, 129, 0.34)',
                        color: '#6ee7b7',
                      };

              const ctaLabel = isSoldOut
                ? 'Sold out'
                : isPolicyBlocked
                  ? 'Policy required'
                  : isUnavailable
                    ? 'Closed'
                    : isRowLoading
                      ? 'Opening…'
                      : !item.isMine && item.mintAccess === 'policy_gated'
                        ? item.requiresInviteCode
                          ? 'Code & Mint'
                          : 'Verify & Mint'
                        : 'Mint';

              return (
                <button
                  key={item.collectionId}
                  type="button"
                  disabled={disabledAll || isUnavailable}
                  onMouseEnter={() => setHoveredKey(rowKey)}
                  onMouseLeave={() => setHoveredKey((k) => (k === rowKey ? null : k))}
                  onClick={() => {
                    if (disabledAll || isUnavailable) return;
                    setActiveKey(rowKey);
                    onDispatchAction({
                      name: 'nft.select_collection',
                      payload: {
                        collectionRef: item.collectionId,
                        collectionName: item.name,
                      },
                    });
                  }}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    padding: isMobile ? '9px 10px' : '10px 12px',
                    background: isHovered ? 'rgba(255, 255, 255, 0.04)' : 'transparent',
                    border: 'none',
                    borderTop: idx > 0 ? '1px solid rgba(255, 255, 255, 0.06)' : 'none',
                    cursor: disabledAll || isUnavailable ? 'not-allowed' : 'pointer',
                    opacity: isUnavailable ? 0.58 : disabledAll && !isRowLoading ? 0.6 : 1,
                    textAlign: 'left',
                    transition: 'background 0.14s ease',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        width: 36,
                        height: 36,
                        borderRadius: 7,
                        overflow: 'hidden',
                        background: '#111111',
                        border: '1px solid rgba(255, 255, 255, 0.1)',
                        flexShrink: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 13,
                        fontWeight: 500,
                        color: '#a3a3a3',
                      }}
                    >
                      {imgSrc ? (
                        <img
                          src={imgSrc}
                          alt=""
                          loading="lazy"
                          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                        />
                      ) : (
                        initialLetter
                      )}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: 500,
                            color: '#f5f5f5',
                            letterSpacing: '-0.01em',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.name}
                        </span>
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 600,
                            padding: '1px 6px',
                            borderRadius: 999,
                            background: accessBadge.bg,
                            border: `1px solid ${accessBadge.border}`,
                            color: accessBadge.color,
                          }}
                        >
                          {accessBadge.label}
                        </span>
                      </div>
                      <span
                        style={{
                          fontSize: 11.5,
                          color: '#737373',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {metaText}
                      </span>
                      {item.mintAccess === 'policy_gated' &&
                        Array.isArray(item.requirements) &&
                        item.requirements.length > 0 && (
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 1 }}>
                            {item.requirements.slice(0, 3).map((req, rIdx) => (
                              <span
                                key={rIdx}
                                style={{
                                  fontSize: 9.5,
                                  padding: '1px 5px',
                                  borderRadius: 5,
                                  background: 'rgba(139, 92, 246, 0.1)',
                                  border: '1px solid rgba(167, 139, 250, 0.25)',
                                  color: '#c4b5fd',
                                }}
                              >
                                {req}
                              </span>
                            ))}
                          </div>
                        )}
                      {isPolicyBlocked && item.viewerBlockedReason && (
                        <span style={{ fontSize: 10.5, color: '#fca5a5' }}>
                          {item.viewerBlockedReason}
                        </span>
                      )}
                    </div>
                  </div>

                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      fontSize: 12,
                      fontWeight: 500,
                      color: isUnavailable
                        ? '#525252'
                        : isRowLoading || isHovered
                          ? '#f5f5f5'
                          : '#a3a3a3',
                      flexShrink: 0,
                      transition: 'color 0.14s ease',
                    }}
                  >
                    {ctaLabel}
                    {!isUnavailable && !isRowLoading && (
                      <svg
                        width="13"
                        height="13"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M9 18l6-6-6-6" />
                      </svg>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {listings.length === 0 && collections.length === 0 && (
        <div style={{ padding: '14px 12px', fontSize: 12, color: '#737373' }}>
          No open collections or listed NFTs on the platform yet.
        </div>
      )}

      {/* Footer: Create New Collection */}
      <button
        type="button"
        disabled={disabledAll}
        onMouseEnter={() => setHoveredKey('__new__')}
        onMouseLeave={() => setHoveredKey((k) => (k === '__new__' ? null : k))}
        onClick={() => {
          if (disabledAll) return;
          setActiveKey('__new__');
          onDispatchAction({
            name: 'nft.open_launch_studio',
            payload: {},
          });
        }}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: isMobile ? '9px 10px' : '10px 12px',
          background:
            hoveredKey === '__new__' && !disabledAll
              ? 'rgba(255, 255, 255, 0.04)'
              : 'rgba(255, 255, 255, 0.015)',
          border: 'none',
          borderTop: '1px solid rgba(255, 255, 255, 0.08)',
          cursor: disabledAll ? 'not-allowed' : 'pointer',
          opacity:
            disabledAll && !(activeKey === '__new__' && busyAction === 'nft.open_launch_studio')
              ? 0.6
              : 1,
          textAlign: 'left',
          transition: 'background 0.14s ease',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: 7,
              background: 'rgba(255, 255, 255, 0.02)',
              border: '1px dashed rgba(255, 255, 255, 0.16)',
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: hoveredKey === '__new__' ? '#f5f5f5' : '#a3a3a3',
            }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
            <span style={{ fontSize: 13, fontWeight: 500, color: '#f5f5f5' }}>
              Launch your own collection
            </span>
            <span style={{ fontSize: 11.5, color: '#737373' }}>
              Deploy a Community, Private, or Policy-Gated NFT collection
            </span>
          </div>
        </div>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 12,
            fontWeight: 500,
            color: hoveredKey === '__new__' ? '#f5f5f5' : '#a3a3a3',
            flexShrink: 0,
          }}
        >
          {activeKey === '__new__' && busyAction === 'nft.open_launch_studio' ? 'Opening…' : 'Create'}
        </span>
      </button>
    </div>
  );
}
