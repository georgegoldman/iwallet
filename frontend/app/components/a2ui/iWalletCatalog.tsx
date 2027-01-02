'use client';

import React, { useEffect, useState } from 'react';
import AppleOptionPicker from '../AppleOptionPicker';
import {
  blockNonDecimalKeyDown,
  DECIMAL_AMOUNT_INPUT_PROPS,
  sanitizeDecimalAmountInput,
} from '../../lib/numericInput';
import NftArtStudioCard from '../NftArtStudioCard';
import PredictionMarketBoardCard, {
  type PredictionMarketBoardData,
} from '../PredictionMarketBoardCard';
import PerpsTradeBoardCard, {
  type PerpsTradeBoardData,
} from '../PerpsTradeBoardCard';
import VaultFundingCard from '../VaultFundingCard';
import {
  ChatChartRenderer,
  isValidChatChartSpec,
  type ChatChartSpecClient,
} from '../EChartsVisualizationCard';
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
  type A2UIAutopilotCockpitSnapshotClient,
  type A2UINftCollectionChoiceItemClient,
  type A2UINftDropCardPropsClient,
  type A2UINftMarketplaceCollectionItemClient,
  type A2UINftMarketplaceListingItemClient,
  type A2UITradePlanCardPropsClient,
  type A2UIVaultFundingCardDataClient,
} from '../../lib/a2ui';
import { backendFetch } from '../../lib/backendFetch';
import { getBackendBaseUrl } from '../../lib/googleAuth';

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
  background: 'var(--hig-surface-secondary)',
  border: '1px solid var(--hig-separator)',
  borderRadius: 10,
  color: 'var(--hig-label)',
  fontSize: 13.5,
  padding: '9px 12px',
  outline: 'none',
  fontFamily: 'var(--iw-font-sans)',
  transition: 'border-color 150ms var(--hig-ease), box-shadow 150ms var(--hig-ease)',
};

const labelStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  fontSize: 12,
  fontWeight: 550,
  color: 'var(--hig-label-secondary)',
  marginBottom: 6,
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
 * Strictly implements Apple Human Interface Guidelines (HIG) semantic light & dark tokens.
 * No raw HTML or executable strings are ever accepted.
 */
export const IWALLET_A2UI_CATALOG: Record<string, A2UICatalogComponent> = {
  Card: (props, children, ctx) => (
    <div
      data-a2ui-node="Card"
      data-interactive-chart="true"
      style={{
        width: '100%',
        borderRadius: props.variant === 'nested' ? 12 : 18,
        background:
          props.variant === 'nested' ? 'var(--hig-surface-secondary)' : 'var(--hig-surface)',
        border: '1px solid var(--hig-separator)',
        boxShadow: props.variant === 'nested' ? 'none' : 'var(--hig-shadow-sm)',
        padding: ctx.isMobile ? 14 : 18,
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        color: 'var(--hig-label)',
        fontFamily: 'var(--iw-font-sans)',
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
    const size = level === 1 ? 19 : level === 2 ? 17 : level === 3 ? 15 : 13.5;
    return (
      <div
        role="heading"
        aria-level={level}
        style={{
          margin: 0,
          fontSize: size,
          fontWeight: 650,
          letterSpacing: '-0.02em',
          color: 'var(--hig-label)',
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
        ? 'var(--hig-label-secondary)'
        : tone === 'subtle'
          ? 'var(--hig-label-tertiary)'
          : tone === 'brand'
            ? 'var(--hig-tint)'
            : 'var(--hig-label)';
    return (
      <div
        style={{
          fontSize: tone === 'subtle' ? 12 : 13.5,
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
          padding: '3px 9px',
          borderRadius: 999,
          fontSize: 11,
          fontWeight: 600,
          letterSpacing: '-0.005em',
          background: isBrand
            ? 'var(--hig-tint-soft)'
            : isSuccess
              ? 'var(--hig-green-soft)'
              : 'var(--hig-fill-tertiary)',
          border: isBrand
            ? '1px solid var(--hig-tint-border)'
            : isSuccess
              ? '1px solid var(--hig-green-border)'
              : '1px solid var(--hig-separator)',
          color: isBrand
            ? 'var(--hig-tint)'
            : isSuccess
              ? 'var(--hig-green)'
              : 'var(--hig-label-secondary)',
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
        background: 'var(--hig-separator)',
      }}
    />
  ),

  Alert: (props) => {
    const tone = String(props.tone || 'info');
    const borderColor =
      tone === 'error'
        ? 'var(--hig-red)'
        : tone === 'success'
          ? 'var(--hig-green)'
          : 'var(--hig-separator-opaque)';
    const bgColor =
      tone === 'error'
        ? 'rgba(215, 0, 21, 0.08)'
        : tone === 'success'
          ? 'var(--hig-green-soft)'
          : 'var(--hig-surface-secondary)';
    const textColor =
      tone === 'error'
        ? 'var(--hig-red)'
        : tone === 'success'
          ? 'var(--hig-green)'
          : 'var(--hig-label-secondary)';
    return (
      <div
        role="status"
        style={{
          borderRadius: 12,
          border: `1px solid ${borderColor}`,
          background: bgColor,
          padding: '10px 13px',
          fontSize: 12.5,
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
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 12,
          background: 'var(--hig-surface-secondary)',
          border: '1px solid var(--hig-separator)',
          overflow: 'hidden',
        }}
      >
        {items.map((item, idx) => (
          <div
            key={idx}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              fontSize: 12.5,
              padding: '9px 12px',
              borderBottom:
                idx < items.length - 1 ? '1px solid var(--hig-separator)' : 'none',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <span style={{ color: 'var(--hig-label-secondary)' }}>{String(item.label || '')}</span>
            <span style={{ color: 'var(--hig-label)', fontWeight: 600, textAlign: 'right' }}>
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
          color: '#0071e3',
          fontSize: 12.5,
          fontWeight: 550,
          textDecoration: 'none',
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
              {props.required ? <span style={{ color: 'var(--hig-red)' }}> *</span> : null}
            </span>
            {isUrlField && normalizedUrl ? (
              <span style={{ color: 'var(--hig-green)', fontWeight: 600 }}>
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
              ? 'var(--hig-red)'
              : isUrlField && normalizedUrl
                ? 'var(--hig-green-border)'
                : 'var(--hig-separator)',
          }}
        />
        {invalidUrlDraft ? (
          <span style={{ fontSize: 11.5, color: 'var(--hig-red)', marginTop: 4 }}>
            Enter a public domain or HTTPS URL (e.g. https://acme.xyz or mydao.org).
          </span>
        ) : props.helperText ? (
          <span style={{ fontSize: 11.5, color: 'var(--hig-label-tertiary)', marginTop: 4 }}>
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
          {...DECIMAL_AMOUNT_INPUT_PROPS}
          value={strVal}
          disabled={Boolean(ctx.busyAction)}
          onKeyDown={blockNonDecimalKeyDown}
          onChange={(e) => {
            if (!bindPath) return;
            const v = sanitizeDecimalAmountInput(e.target.value);
            if (v === '') {
              ctx.onUpdatePath(bindPath, '');
              return;
            }
            if (v.endsWith('.')) {
              ctx.onUpdatePath(bindPath, v);
              return;
            }
            const parsed = Number(v);
            ctx.onUpdatePath(bindPath, Number.isFinite(parsed) ? parsed : v);
          }}
          style={{ ...baseInputStyle, fontVariantNumeric: 'tabular-nums' }}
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
        <AppleOptionPicker
          title={props.label ? String(props.label) : 'Select Option'}
          value={strVal}
          disabled={Boolean(ctx.busyAction)}
          onChange={(val) => {
            if (bindPath) ctx.onUpdatePath(bindPath, val);
          }}
          options={options.map((opt) => ({
            value: opt.value,
            label: opt.label,
          }))}
        />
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
          gap: 9,
          fontSize: 13,
          color: 'var(--hig-label)',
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
          style={{ accentColor: 'var(--hig-tint)', width: 16, height: 16, cursor: 'pointer' }}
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
          minHeight: 40,
          padding: '9px 18px',
          borderRadius: 12,
          fontSize: 13.5,
          fontWeight: 600,
          letterSpacing: '-0.01em',
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled && !isBusy ? 0.52 : 1,
          background: isPrimary ? 'var(--hig-tint)' : 'var(--hig-surface-secondary)',
          border: isPrimary ? 'none' : '1px solid var(--hig-separator)',
          color: isPrimary ? 'var(--hig-tint-fg)' : 'var(--hig-label)',
          boxShadow: isPrimary ? 'var(--hig-tint-shadow)' : 'none',
          transition: 'all 150ms var(--hig-ease)',
        }}
      >
        {isBusy ? 'Processing…' : String(props.label || 'Continue')}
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

  'iwallet:NftDropCard': (props, _children, ctx) => {
    const dropProps = props as unknown as A2UINftDropCardPropsClient;
    if (!dropProps || !dropProps.collectionId) return null;
    return (
      <NftDropCardWidget
        drop={dropProps}
        isMobile={ctx.isMobile}
        busyAction={ctx.busyAction}
        onDispatchAction={ctx.onDispatchAction}
      />
    );
  },

  'iwallet:MarketChart': (props, _children, ctx) => {
    const spec = props.spec as ChatChartSpecClient | undefined;
    if (!isValidChatChartSpec(spec)) return null;
    return <ChatChartRenderer spec={spec} isMobile={ctx.isMobile} />;
  },

  'iwallet:DataVisualization': (props, _children, ctx) => {
    const spec = props.spec as ChatChartSpecClient | undefined;
    if (!isValidChatChartSpec(spec)) return null;
    return <ChatChartRenderer spec={spec} isMobile={ctx.isMobile} />;
  },

  'iwallet:TradePlanCard': (props, _children, ctx) => {
    const tradeProps = props as unknown as A2UITradePlanCardPropsClient;
    if (!tradeProps || !tradeProps.plan) return null;
    return (
      <TradePlanCardWidget
        data={tradeProps}
        isMobile={ctx.isMobile}
        busyAction={ctx.busyAction}
        onDispatchAction={ctx.onDispatchAction}
      />
    );
  },

  'iwallet:AutopilotCockpit': (props, _children, ctx) => {
    const cockpit = props.cockpit as A2UIAutopilotCockpitSnapshotClient | undefined;
    if (!cockpit || cockpit.kind !== 'autopilot_cockpit') return null;
    return (
      <AutopilotCockpitWidget
        initialCockpit={cockpit}
        isMobile={ctx.isMobile}
        busyAction={ctx.busyAction}
        onDispatchAction={ctx.onDispatchAction}
      />
    );
  },

  'iwallet:PredictionMarketBoard': (props, _children, ctx) => {
    const board = props.board as PredictionMarketBoardData | undefined;
    if (!board || !Array.isArray(board.markets)) return null;
    return (
      <PredictionMarketBoardCard
        board={board}
        isMobile={ctx.isMobile}
        onDispatchAction={ctx.onDispatchAction}
      />
    );
  },

  'iwallet:PerpsTradeBoard': (props, _children, ctx) => {
    const board = props.board as PerpsTradeBoardData | undefined;
    if (!board) return null;
    return (
      <PerpsTradeBoardCard
        board={board}
        isMobile={ctx.isMobile}
        onDispatchAction={ctx.onDispatchAction}
      />
    );
  },

  'iwallet:VaultFundingCard': (props, _children, ctx) => {
    const funding = props.funding as A2UIVaultFundingCardDataClient | undefined;
    if (!funding || funding.kind !== 'vault_funding_card') return null;
    return (
      <VaultFundingCard
        funding={funding}
        isMobile={ctx.isMobile}
        busyAction={ctx.busyAction}
        onDispatchAction={ctx.onDispatchAction}
      />
    );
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
        background: 'var(--hig-surface-secondary)',
        border: '1px solid var(--hig-separator)',
        overflow: 'hidden',
        color: 'var(--hig-label)',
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
                borderTop: idx > 0 ? '1px solid var(--hig-separator)' : 'none',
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
                    border: '1px solid var(--hig-separator)',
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
                      color: 'var(--hig-label)',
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
          borderTop: '1px solid var(--hig-separator)',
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
              background: 'var(--hig-surface-secondary)',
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
                color: 'var(--hig-label)',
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

function formatCountdownLabel(targetMs?: number, nowMs?: number): string | null {
  if (!targetMs || !nowMs || targetMs <= nowMs) return null;
  const totalSec = Math.floor((targetMs - nowMs) / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  return `${m}m ${s}s`;
}

function NftDropCardWidget({
  drop,
  isMobile,
  busyAction,
  onDispatchAction,
}: {
  drop: A2UINftDropCardPropsClient;
  isMobile: boolean;
  busyAction: string | null;
  onDispatchAction: (action: A2UIActionDescriptor) => void;
}) {
  const [quantity, setQuantity] = useState(1);
  const [inviteCode, setInviteCode] = useState('');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const countdownTargetMs =
    drop.nextPhaseStartsAtMs && drop.nextPhaseStartsAtMs > nowMs
      ? drop.nextPhaseStartsAtMs
      : drop.activePhase?.endAtMs && drop.activePhase.endAtMs > nowMs
        ? drop.activePhase.endAtMs
        : undefined;

  useEffect(() => {
    if (!countdownTargetMs) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [countdownTargetMs]);

  const countdownStr = formatCountdownLabel(countdownTargetMs, nowMs);
  const countdownPrefix =
    drop.nextPhaseStartsAtMs && drop.nextPhaseStartsAtMs > nowMs
      ? `${drop.nextPhaseName || 'Next phase'} in`
      : drop.activePhase?.endAtMs && drop.activePhase.endAtMs > nowMs
        ? `${drop.activePhase.name} ends in`
        : null;

  const disabledAll = Boolean(busyAction);
  const imgSrc = drop.imageUrl ? resolveDiceBearDisplayUrl(drop.imageUrl) : '';
  const initialLetter = (drop.name || 'D').trim().charAt(0).toUpperCase();
  const maxRemainingSupply =
    typeof drop.remainingSupply === 'number' && drop.remainingSupply > 0
      ? drop.remainingSupply
      : 10;
  const maxRemainingWallet =
    typeof drop.activePhase?.remainingForUser === 'number' && drop.activePhase.remainingForUser > 0
      ? drop.activePhase.remainingForUser
      : 10;
  const maxQty = Math.max(1, Math.min(10, maxRemainingSupply, maxRemainingWallet));
  const clampedQty = Math.max(1, Math.min(maxQty, quantity));
  const unitPrice = drop.isCreator ? 0 : Number(drop.effectivePriceSui || 0);
  const totalPrice = Number((unitPrice * clampedQty).toFixed(6));
  const canInstantMint =
    !drop.soldOut &&
    (drop.isCreator ||
      drop.allowed ||
      (drop.canMintWithCode && Boolean(inviteCode.trim())));
  const needsCodePrompt = !drop.isCreator && !drop.allowed && (drop.canMintWithCode || drop.needsInviteCode);
  const canReveal = Boolean(
    drop.isCreator && drop.blindReveal?.enabled && !drop.blindReveal.revealed
  );
  const canCustomize = drop.isCreator || drop.metadataMode !== 'official_locked';

  const suiscanHref = sanitizeExternalHref(drop.collectionSuiscanUrl);
  const websiteHref = sanitizeExternalHref(drop.website);

  return (
    <div
      style={{
        width: '100%',
        maxWidth: 560,
        borderRadius: 12,
        background: 'linear-gradient(180deg, rgba(20, 20, 24, 0.96) 0%, rgba(12, 12, 15, 0.98) 100%)',
        border: '1px solid var(--hig-separator)',
        overflow: 'hidden',
        color: 'var(--hig-label)',
      }}
    >
      {/* Hero Header */}
      <div
        style={{
          padding: isMobile ? 12 : 14,
          display: 'flex',
          gap: 12,
          alignItems: 'flex-start',
          background:
            'radial-gradient(circle at top right, var(--hig-tint-soft), transparent 55%)',
          borderBottom: '1px solid var(--hig-separator)',
        }}
      >
        <div
          style={{
            width: 64,
            height: 64,
            borderRadius: 10,
            overflow: 'hidden',
            background: '#111111',
            border: '1px solid var(--hig-tint-border)',
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 22,
            fontWeight: 700,
            color: '#a3a3a3',
          }}
        >
          {imgSrc ? (
            <img
              src={imgSrc}
              alt={drop.name}
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            />
          ) : (
            initialLetter
          )}
        </div>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 15, fontWeight: 700, color: '#ffffff', letterSpacing: '-0.015em' }}>
              {drop.name}
            </span>
            {drop.symbol && (
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  color: '#a3a3a3',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                }}
              >
                ${drop.symbol}
              </span>
            )}
            {drop.metadataMode === 'official_locked' && (
              <span
                style={{
                  fontSize: 9.5,
                  fontWeight: 700,
                  padding: '2px 6px',
                  borderRadius: 999,
                  background: 'var(--hig-tint-soft)',
                  border: '1px solid var(--hig-tint-border)',
                  color: 'var(--hig-tint)',
                }}
              >
                Official Drop
              </span>
            )}
            {drop.blindReveal?.enabled && (
              <span
                style={{
                  fontSize: 9.5,
                  fontWeight: 700,
                  padding: '2px 6px',
                  borderRadius: 999,
                  background: drop.blindReveal.revealed
                    ? 'var(--hig-green-soft)'
                    : 'rgba(139, 92, 246, 0.18)',
                  border: drop.blindReveal.revealed
                    ? '1px solid var(--hig-green-border)'
                    : '1px solid rgba(167, 139, 250, 0.42)',
                  color: drop.blindReveal.revealed ? '#6ee7b7' : '#ddd6fe',
                }}
              >
                {drop.blindReveal.revealed ? '✨ Revealed' : '🔮 Mystery Reveal'}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11, color: '#a3a3a3' }}>
            {drop.creatorHandle && (
              <span>
                by <strong style={{ color: '#e5e5e5' }}>{drop.isCreator ? 'You' : drop.creatorHandle}</strong>
              </span>
            )}
            {suiscanHref && (
              <a
                href={suiscanHref}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: 'var(--hig-tint)', textDecoration: 'underline' }}
              >
                Suiscan ↗
              </a>
            )}
            {websiteHref && (
              <a
                href={websiteHref}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: '#ffa88c', textDecoration: 'underline' }}
              >
                {formatProjectUrlHost(websiteHref) || 'Website'} ↗
              </a>
            )}
          </div>
          {drop.description && (
            <div style={{ fontSize: 11.5, color: '#a3a3a3', lineHeight: 1.4 }}>
              {drop.description}
            </div>
          )}
        </div>
      </div>

      {/* TradePort Live Analytics Strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: isMobile ? 'repeat(3, minmax(0, 1fr))' : 'repeat(5, minmax(0, 1fr))',
          borderBottom: '1px solid var(--hig-separator)',
          background: 'var(--hig-surface-secondary)',
        }}
      >
        {[
          {
            label: 'Floor',
            value:
              drop.floorPriceSui !== null && drop.floorPriceSui !== undefined
                ? `${drop.floorPriceSui} SUI`
                : '—',
          },
          {
            label: 'Volume',
            value: drop.totalVolumeSui > 0 ? `${drop.totalVolumeSui} SUI` : '0 SUI',
          },
          { label: 'Holders', value: String(drop.uniqueHolders ?? 0) },
          {
            label: 'Listed',
            value:
              drop.listedCount > 0
                ? `${drop.listedCount} (${drop.listedPct}%)`
                : '0',
          },
          { label: 'Royalty', value: `${drop.royaltyPct}%` },
        ].map((stat, idx) => (
          <div
            key={stat.label}
            style={{
              padding: '8px 10px',
              borderLeft: idx > 0 ? '1px solid var(--hig-separator)' : 'none',
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
            }}
          >
            <span style={{ fontSize: 9.5, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#737373' }}>
              {stat.label}
            </span>
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--hig-label)' }}>{stat.value}</span>
          </div>
        ))}
      </div>

      {/* Supply Progress Bar + Live Countdown */}
      <div style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5 }}>
          <span style={{ color: '#d4d4d4', fontWeight: 600 }}>
            {drop.maxSupply > 0
              ? `${drop.mintedCount} / ${drop.maxSupply} minted (${drop.mintProgressPct}%)`
              : `${drop.mintedCount} minted (Open Edition)`}
          </span>
          {countdownStr && countdownPrefix && (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                color: '#fcd34d',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              }}
            >
              ⏱ {countdownPrefix} {countdownStr}
            </span>
          )}
        </div>
        {drop.maxSupply > 0 && (
          <div
            style={{
              width: '100%',
              height: 6,
              borderRadius: 999,
              background: 'var(--hig-fill-tertiary)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${Math.max(2, Math.min(100, drop.mintProgressPct))}%`,
                height: '100%',
                borderRadius: 999,
                background: drop.soldOut
                  ? '#737373'
                  : 'var(--hig-tint)',
                transition: 'width 0.35s ease',
              }}
            />
          </div>
        )}
      </div>

      {/* Multi-Phase Timeline */}
      {Array.isArray(drop.phases) && drop.phases.length > 0 && (
        <div
          style={{
            padding: '0 14px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div
            style={{
              fontSize: 10,
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.06em',
              color: '#8a8a8a',
            }}
          >
            Mint Phases ({drop.phases.length})
          </div>
          {drop.phases.map((p, idx) => {
            const isLive = p.scheduleState === 'live';
            const isSelected = Boolean(p.isSelected);
            const stateTone =
              p.scheduleState === 'live'
                ? { label: 'LIVE', bg: 'var(--hig-green-soft)', color: 'var(--hig-green)' }
                : p.scheduleState === 'upcoming'
                  ? { label: 'UPCOMING', bg: 'rgba(245, 158, 11, 0.15)', color: '#fcd34d' }
                  : p.scheduleState === 'sold_out'
                    ? { label: 'SOLD OUT', bg: 'rgba(148, 163, 184, 0.14)', color: 'var(--hig-label-tertiary)' }
                    : { label: 'ENDED', bg: 'rgba(148, 163, 184, 0.12)', color: '#737373' };
            return (
              <div
                key={p.id}
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: isSelected
                    ? 'var(--hig-green-soft)'
                    : 'rgba(255, 255, 255, 0.025)',
                  border: isSelected
                    ? '1px solid var(--hig-green-border)'
                    : '1px solid var(--hig-separator)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--hig-label)' }}>
                      {idx + 1}. {p.name}
                    </span>
                    <span
                      style={{
                        fontSize: 9,
                        fontWeight: 700,
                        padding: '1px 5px',
                        borderRadius: 4,
                        background: stateTone.bg,
                        color: stateTone.color,
                      }}
                    >
                      {stateTone.label}
                    </span>
                    {isLive && p.eligible && (
                      <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--hig-green)' }}>
                        ✓ Eligible
                      </span>
                    )}
                  </div>
                  <span style={{ fontSize: 10.5, color: '#8a8a8a' }}>
                    {p.priceSui > 0 ? `${p.priceSui} SUI` : 'Free'}
                    {p.maxPerWallet ? ` · Max ${p.maxPerWallet}/wallet` : ''}
                    {p.phaseSupplyCap
                      ? ` · ${p.phaseMintedCount ?? 0}/${p.phaseSupplyCap} minted`
                      : ''}
                  </span>
                </div>
                {p.requirements && p.requirements.length > 0 && (
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {p.requirements.slice(0, 2).map((r, rIdx) => (
                      <span
                        key={rIdx}
                        style={{
                          fontSize: 9.5,
                          padding: '1px 6px',
                          borderRadius: 5,
                          background: 'rgba(139, 92, 246, 0.12)',
                          border: '1px solid rgba(167, 139, 250, 0.28)',
                          color: '#ddd6fe',
                        }}
                      >
                        {r}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Rare Traits Strip */}
      {Array.isArray(drop.topTraits) && drop.topTraits.length > 0 && (
        <div style={{ padding: '0 14px 10px', display: 'flex', gap: 5, flexWrap: 'wrap' }}>
          {drop.topTraits.map((t, idx) => (
            <span
              key={idx}
              style={{
                fontSize: 10,
                padding: '2px 7px',
                borderRadius: 6,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
                color: '#d4d4d4',
              }}
            >
              <span style={{ color: '#8a8a8a' }}>{t.traitType}:</span> {t.value}{' '}
              <strong style={{ color: 'var(--hig-tint)' }}>{t.rarityPct}%</strong>
            </span>
          ))}
        </div>
      )}

      {/* Eligibility Status + 1-Click Mint Bar */}
      <div
        style={{
          padding: isMobile ? 12 : 14,
          borderTop: '1px solid var(--hig-separator)',
          background: 'var(--hig-surface-secondary)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        {/* Instant Eligibility Pill */}
        <div
          style={{
            fontSize: 11.5,
            fontWeight: 500,
            padding: '7px 10px',
            borderRadius: 7,
            background: drop.soldOut
              ? 'rgba(148, 163, 184, 0.1)'
              : drop.isCreator || drop.allowed
                ? 'var(--hig-green-soft)'
                : needsCodePrompt
                  ? 'rgba(139, 92, 246, 0.14)'
                  : 'rgba(245, 158, 11, 0.12)',
            border: drop.soldOut
              ? '1px solid rgba(148, 163, 184, 0.25)'
              : drop.isCreator || drop.allowed
                ? '1px solid var(--hig-green-border)'
                : needsCodePrompt
                  ? '1px solid rgba(167, 139, 250, 0.35)'
                  : '1px solid rgba(245, 158, 11, 0.32)',
            color: drop.soldOut
              ? '#94a3b8'
              : drop.isCreator || drop.allowed
                ? '#6ee7b7'
                : needsCodePrompt
                  ? '#ddd6fe'
                  : '#fcd34d',
          }}
        >
          {drop.soldOut
            ? 'Sold out — browse listed items on the secondary Kiosk market.'
            : drop.isCreator
              ? `✓ Creator access — mint free or manage reveal below.`
              : drop.allowed
                ? `✓ You're Eligible${drop.activePhase ? ` (${drop.activePhase.name})` : ''} · ${
                    unitPrice > 0 ? `${unitPrice} SUI` : 'Free Mint'
                  }`
                : needsCodePrompt
                  ? '🔑 Enter the invite / claim code below to unlock instant mint.'
                  : `🔒 ${drop.reasons?.[0] || 'Eligibility requirements not met yet.'}`}
        </div>

        {needsCodePrompt && !drop.soldOut && (
          <input
            type="text"
            value={inviteCode}
            disabled={disabledAll}
            onChange={(e) => setInviteCode(e.target.value)}
            placeholder="Enter invite / claim code…"
            style={{
              ...baseInputStyle,
              borderColor: 'rgba(167, 139, 250, 0.42)',
            }}
          />
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {!drop.soldOut && (drop.isCreator || drop.allowed || drop.canMintWithCode) && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                borderRadius: 6,
                border: '1px solid var(--hig-separator)',
                background: '#111111',
                overflow: 'hidden',
              }}
            >
              <button
                type="button"
                disabled={disabledAll || clampedQty <= 1}
                onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                style={{
                  width: 30,
                  height: 34,
                  border: 'none',
                  background: 'transparent',
                  color: '#e5e5e5',
                  cursor: disabledAll || clampedQty <= 1 ? 'not-allowed' : 'pointer',
                  fontSize: 15,
                }}
              >
                −
              </button>
              <span
                style={{
                  minWidth: 26,
                  textAlign: 'center',
                  fontSize: 12.5,
                  fontWeight: 700,
                  color: '#ffffff',
                }}
              >
                {clampedQty}
              </span>
              <button
                type="button"
                disabled={disabledAll || clampedQty >= maxQty}
                onClick={() => setQuantity((q) => Math.min(maxQty, q + 1))}
                style={{
                  width: 30,
                  height: 34,
                  border: 'none',
                  background: 'transparent',
                  color: '#e5e5e5',
                  cursor: disabledAll || clampedQty >= maxQty ? 'not-allowed' : 'pointer',
                  fontSize: 15,
                }}
              >
                +
              </button>
            </div>
          )}

          {!drop.soldOut && (
            <button
              type="button"
              disabled={disabledAll || !canInstantMint}
              onClick={() => {
                if (disabledAll || !canInstantMint) return;
                onDispatchAction({
                  name: 'nft.instant_mint',
                  payload: {
                    collectionRef: drop.collectionId,
                    collectionName: drop.name,
                    quantity: clampedQty,
                    ...(inviteCode.trim() ? { inviteCode: inviteCode.trim() } : {}),
                    ...(drop.activePhase?.id ? { phaseId: drop.activePhase.id } : {}),
                  },
                });
              }}
              style={{
                flex: 1,
                minHeight: 36,
                padding: '8px 14px',
                borderRadius: 6,
                border: canInstantMint
                  ? '1px solid var(--hig-tint, #18181b)'
                  : '1px solid var(--hig-separator)',
                background: canInstantMint
                  ? 'var(--hig-tint, #18181b)'
                  : 'rgba(255, 255, 255, 0.05)',
                color: canInstantMint ? '#ffffff' : '#737373',
                fontSize: 12.5,
                fontWeight: 700,
                cursor: disabledAll || !canInstantMint ? 'not-allowed' : 'pointer',
                opacity: disabledAll && busyAction !== 'nft.instant_mint' ? 0.6 : 1,
              }}
            >
              {busyAction === 'nft.instant_mint'
                ? 'Minting on Sui…'
                : totalPrice > 0
                  ? `⚡ Mint ${clampedQty > 1 ? `${clampedQty}x ` : ''}Now · ${totalPrice} SUI`
                  : `⚡ Free Mint${clampedQty > 1 ? ` ×${clampedQty}` : ''}`}
            </button>
          )}

          {!drop.soldOut && canCustomize && (drop.isCreator || drop.allowed || drop.canMintWithCode) && (
            <button
              type="button"
              disabled={disabledAll}
              onClick={() => {
                if (disabledAll) return;
                onDispatchAction({
                  name: 'nft.select_collection',
                  payload: {
                    collectionRef: drop.collectionId,
                    collectionName: drop.name,
                    quantity: clampedQty,
                  },
                });
              }}
              style={{
                minHeight: 36,
                padding: '8px 12px',
                borderRadius: 6,
                border: '1px solid var(--hig-separator)',
                background: 'var(--hig-surface-secondary)',
                color: '#e5e5e5',
                fontSize: 12,
                fontWeight: 600,
                cursor: disabledAll ? 'not-allowed' : 'pointer',
              }}
            >
              {busyAction === 'nft.select_collection' ? 'Opening…' : 'Customize Art'}
            </button>
          )}

          {canReveal && (
            <button
              type="button"
              disabled={disabledAll}
              onClick={() => {
                if (disabledAll) return;
                onDispatchAction({
                  name: 'nft.reveal_collection',
                  payload: {
                    collectionRef: drop.collectionId,
                    collectionName: drop.name,
                  },
                });
              }}
              style={{
                width: '100%',
                minHeight: 36,
                padding: '8px 14px',
                borderRadius: 6,
                border: '1px solid rgba(167, 139, 250, 0.5)',
                background: 'rgba(139, 92, 246, 0.22)',
                color: '#ede9fe',
                fontSize: 12.5,
                fontWeight: 700,
                cursor: disabledAll ? 'not-allowed' : 'pointer',
              }}
            >
              {busyAction === 'nft.reveal_collection'
                ? 'Revealing on Sui…'
                : `✨ Reveal Mystery Collection${drop.unrevealedCount > 0 ? ` (${drop.unrevealedCount} editions)` : ''}`}
            </button>
          )}
        </div>
      </div>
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
  const [tab, setTab] = useState<'all' | 'drops' | 'listed'>('all');
  const [sortBy, setSortBy] = useState<'trending' | 'free' | 'floor_asc'>('trending');

  useEffect(() => {
    if (!busyAction) {
      setActiveKey(null);
    }
  }, [busyAction]);

  const disabledAll = Boolean(busyAction);

  const sortedCollections = [...collections].sort((a, b) => {
    if (sortBy === 'free') {
      const aFree = a.mintPriceSui === 0 ? 0 : 1;
      const bFree = b.mintPriceSui === 0 ? 0 : 1;
      if (aFree !== bFree) return aFree - bFree;
      return a.mintPriceSui - b.mintPriceSui;
    }
    if (sortBy === 'floor_asc') {
      const af = a.floorPriceSui ?? Number.POSITIVE_INFINITY;
      const bf = b.floorPriceSui ?? Number.POSITIVE_INFINITY;
      if (af !== bf) return af - bf;
      return a.mintPriceSui - b.mintPriceSui;
    }
    // Trending: highest volume + minted count + open status
    const aScore = (a.totalVolumeSui || 0) * 10 + (a.mintedCount || 0) + (a.publicMintOpen ? 5 : 0);
    const bScore = (b.totalVolumeSui || 0) * 10 + (b.mintedCount || 0) + (b.publicMintOpen ? 5 : 0);
    return bScore - aScore;
  });

  const sortedListings = [...listings].sort((a, b) =>
    sortBy === 'floor_asc' ? a.priceSui - b.priceSui : 0
  );

  const showListings = (tab === 'all' || tab === 'listed') && sortedListings.length > 0;
  const showCollections = (tab === 'all' || tab === 'drops') && sortedCollections.length > 0;

  return (
    <div
      style={{
        width: '100%',
        maxWidth: 560,
        borderRadius: 10,
        background: 'var(--hig-surface-secondary)',
        border: '1px solid var(--hig-separator)',
        overflow: 'hidden',
        color: 'var(--hig-label)',
      }}
    >
      {/* TradePort-style Filter & Sort Header Bar */}
      {(listings.length > 0 || collections.length > 0) && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
            padding: '7px 10px',
            background: 'rgba(255, 255, 255, 0.025)',
            borderBottom: '1px solid var(--hig-separator)',
          }}
        >
          <div style={{ display: 'flex', gap: 4 }}>
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'drops', label: `Drops (${collections.length})` },
                { id: 'listed', label: `Listed (${listings.length})` },
              ] as const
            ).map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  style={{
                    fontSize: 10.5,
                    fontWeight: 600,
                    padding: '3px 8px',
                    borderRadius: 6,
                    border: active
                      ? '1px solid var(--hig-tint-border)'
                      : '1px solid var(--hig-separator)',
                    background: active ? 'var(--hig-tint-soft)' : 'transparent',
                    color: active ? '#ffb9a1' : '#a3a3a3',
                    cursor: 'pointer',
                  }}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            {(
              [
                { id: 'trending', label: 'Trending' },
                { id: 'free', label: 'Free Mint' },
                { id: 'floor_asc', label: 'Floor ↑' },
              ] as const
            ).map((s) => {
              const active = sortBy === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSortBy(s.id)}
                  style={{
                    fontSize: 10,
                    fontWeight: 600,
                    padding: '3px 7px',
                    borderRadius: 5,
                    border: 'none',
                    background: active ? 'rgba(255, 255, 255, 0.1)' : 'transparent',
                    color: active ? '#ffffff' : '#737373',
                    cursor: 'pointer',
                  }}
                >
                  {s.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Section 1: Listed Kiosk NFTs for Sale */}
      {showListings && (
        <div>
          <div
            style={{
              padding: '7px 12px',
              fontSize: 10.5,
              fontWeight: 600,
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
              color: '#86efac',
              background: 'var(--hig-green-soft)',
              borderBottom: '1px solid var(--hig-separator)',
            }}
          >
            Listed to Buy ({sortedListings.length})
          </div>
          <div style={{ maxHeight: 220, overflowY: 'auto' }}>
            {sortedListings.map((item, idx) => {
              const rowKey = `buy:${item.nftId}`;
              const isRowLoading =
                activeKey === rowKey && busyAction === 'nft.purchase_listing';
              const autoBuyBlocked = item.autoSettleSupported === false;
              const isRowDisabled = disabledAll || autoBuyBlocked;
              const isHovered = hoveredKey === rowKey && !isRowDisabled;
              const initialLetter = (item.name || 'N').trim().charAt(0).toUpperCase();
              const imgSrc = item.imageUrl ? resolveDiceBearDisplayUrl(item.imageUrl) : '';
              const priceLabel = `${item.priceSui} SUI`;
              const metaParts = [
                item.collectionName,
                item.priceUsd && item.priceUsd > 0 ? `~$${item.priceUsd}` : null,
                typeof item.royaltyPct === 'number' && item.royaltyPct > 0
                  ? `${item.royaltyPct}% royalty`
                  : null,
                typeof item.totalCostSui === 'number' && item.totalCostSui > item.priceSui
                  ? `total ${item.totalCostSui} SUI`
                  : null,
                item.requiresKioskLock ? 'Kiosk lock' : null,
              ].filter(Boolean);

              return (
                <button
                  key={item.nftId}
                  type="button"
                  disabled={isRowDisabled}
                  onMouseEnter={() => setHoveredKey(rowKey)}
                  onMouseLeave={() => setHoveredKey((k) => (k === rowKey ? null : k))}
                  onClick={() => {
                    if (isRowDisabled) return;
                    setActiveKey(rowKey);
                    onDispatchAction({
                      name: 'nft.purchase_listing',
                      payload: {
                        nftRef: item.nftId,
                        nftName: item.name,
                        priceSui: item.priceSui,
                        ...(item.sellerKioskId ? { sellerKioskId: item.sellerKioskId } : {}),
                        ...(item.nftType ? { nftType: item.nftType } : {}),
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
                    borderTop: idx > 0 ? '1px solid var(--hig-separator)' : 'none',
                    cursor: isRowDisabled ? 'not-allowed' : 'pointer',
                    opacity: isRowDisabled && !isRowLoading ? 0.6 : 1,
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
                        border: item.isExternal
                          ? '1px solid rgba(56, 189, 248, 0.4)'
                          : '1px solid var(--hig-green-border)',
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
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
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
                          {item.name}
                        </span>
                        {item.isExternal ? (
                          <span
                            style={{
                              fontSize: 9.5,
                              fontWeight: 600,
                              padding: '1px 5px',
                              borderRadius: 999,
                              background: 'rgba(56, 189, 248, 0.14)',
                              border: '1px solid rgba(56, 189, 248, 0.35)',
                              color: '#7dd3fc',
                              flexShrink: 0,
                            }}
                          >
                            External Sui
                          </span>
                        ) : null}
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
                      background: autoBuyBlocked
                        ? 'rgba(148, 163, 184, 0.14)'
                        : 'var(--hig-green-soft)',
                      border: autoBuyBlocked
                        ? '1px solid rgba(148, 163, 184, 0.32)'
                        : '1px solid var(--hig-green-border)',
                      color: autoBuyBlocked ? '#cbd5e1' : '#6ee7b7',
                      flexShrink: 0,
                    }}
                  >
                    {isRowLoading ? 'Buying…' : autoBuyBlocked ? 'Custom Rule' : `Buy · ${priceLabel}`}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Section 2: Collections & Launchpad Drops */}
      {showCollections && (
        <div
          style={{
            borderTop: showListings ? '1px solid var(--hig-separator)' : 'none',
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
              background: 'var(--hig-surface-secondary)',
              borderBottom: '1px solid var(--hig-separator)',
            }}
          >
            Launchpad Drops &amp; Collections ({sortedCollections.length})
          </div>
          <div style={{ maxHeight: 360, overflowY: 'auto' }}>
            {sortedCollections.map((item, idx) => {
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
                (!item.isMine && !item.publicMintOpen && !item.policyGatedOpen);
              const isRowLoading =
                activeKey === rowKey &&
                (busyAction === 'nft.inspect_drop' || busyAction === 'nft.select_collection');
              const isHovered = hoveredKey === rowKey && !disabledAll;
              const initialLetter = (item.name || 'C').trim().charAt(0).toUpperCase();
              const imgSrc = item.imageUrl ? resolveDiceBearDisplayUrl(item.imageUrl) : '';
              const supplyLabel =
                item.maxSupply > 0
                  ? `${item.mintedCount} / ${item.maxSupply}`
                  : `${item.mintedCount} minted`;
              const progressPct =
                typeof item.mintProgressPct === 'number'
                  ? item.mintProgressPct
                  : item.maxSupply > 0
                    ? Math.min(100, Number(((item.mintedCount / item.maxSupply) * 100).toFixed(1)))
                    : 0;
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
              const analyticsParts = [
                item.floorPriceSui !== null && item.floorPriceSui !== undefined
                  ? `Floor ${item.floorPriceSui} SUI`
                  : null,
                typeof item.totalVolumeSui === 'number' && item.totalVolumeSui > 0
                  ? `Vol ${item.totalVolumeSui} SUI`
                  : null,
                typeof item.uniqueHolders === 'number' && item.uniqueHolders > 0
                  ? `${item.uniqueHolders} holder${item.uniqueHolders === 1 ? '' : 's'}`
                  : null,
              ].filter(Boolean);

              const accessBadge =
                item.activePhaseName
                  ? {
                      label: item.activePhaseName,
                      bg: 'var(--hig-green-soft)',
                      border: 'rgba(16, 185, 129, 0.42)',
                      color: 'var(--hig-green)',
                    }
                  : item.mintAccess === 'policy_gated'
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
                          color: 'var(--hig-label-secondary)',
                        }
                      : {
                          label: 'Community',
                          bg: 'var(--hig-green-soft)',
                          border: 'rgba(16, 185, 129, 0.34)',
                          color: 'var(--hig-green)',
                        };

              const ctaLabel = isRowLoading
                ? 'Opening…'
                : isSoldOut
                  ? 'Stats'
                  : isPolicyBlocked
                    ? 'Inspect'
                    : isUnavailable
                      ? 'View'
                      : !item.isMine && item.mintAccess === 'policy_gated'
                        ? item.requiresInviteCode
                          ? 'Code & Mint'
                          : 'Check & Mint'
                        : 'Open Drop';

              return (
                <button
                  key={item.collectionId}
                  type="button"
                  disabled={disabledAll}
                  onMouseEnter={() => setHoveredKey(rowKey)}
                  onMouseLeave={() => setHoveredKey((k) => (k === rowKey ? null : k))}
                  onClick={() => {
                    if (disabledAll) return;
                    setActiveKey(rowKey);
                    onDispatchAction({
                      name: 'nft.inspect_drop',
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
                    borderTop: idx > 0 ? '1px solid var(--hig-separator)' : 'none',
                    cursor: disabledAll ? 'not-allowed' : 'pointer',
                    opacity: disabledAll && !isRowLoading ? 0.6 : 1,
                    textAlign: 'left',
                    transition: 'background 0.14s ease',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        width: 40,
                        height: 40,
                        borderRadius: 8,
                        overflow: 'hidden',
                        background: '#111111',
                        border: '1px solid var(--hig-separator)',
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

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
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
                        {item.metadataMode === 'official_locked' && (
                          <span
                            style={{
                              fontSize: 9,
                              fontWeight: 700,
                              padding: '1px 5px',
                              borderRadius: 999,
                              background: 'var(--hig-tint-soft)',
                              border: '1px solid var(--hig-tint-border)',
                              color: 'var(--hig-tint)',
                            }}
                          >
                            Official
                          </span>
                        )}
                        {item.blindRevealEnabled && !item.blindRevealRevealed && (
                          <span
                            style={{
                              fontSize: 9,
                              fontWeight: 700,
                              padding: '1px 5px',
                              borderRadius: 999,
                              background: 'rgba(139, 92, 246, 0.16)',
                              border: '1px solid rgba(167, 139, 250, 0.36)',
                              color: '#ddd6fe',
                            }}
                          >
                            🔮 Mystery
                          </span>
                        )}
                      </div>
                      <span
                        style={{
                          fontSize: 11,
                          color: '#8a8a8a',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {metaText}
                        {analyticsParts.length > 0 ? ` · ${analyticsParts.join(' · ')}` : ''}
                      </span>
                      {item.maxSupply > 0 && (
                        <div
                          style={{
                            width: '100%',
                            maxWidth: 220,
                            height: 4,
                            borderRadius: 999,
                            background: 'var(--hig-fill-tertiary)',
                            overflow: 'hidden',
                          }}
                        >
                          <div
                            style={{
                              width: `${Math.max(2, progressPct)}%`,
                              height: '100%',
                              borderRadius: 999,
                              background: isSoldOut
                                ? '#737373'
                                : 'var(--hig-tint)',
                            }}
                          />
                        </div>
                      )}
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
                        <span style={{ fontSize: 10, color: 'var(--hig-red)' }}>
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
                      fontSize: 11.5,
                      fontWeight: 600,
                      padding: '4px 8px',
                      borderRadius: 6,
                      background: isRowLoading || isHovered ? 'var(--hig-tint-soft)' : 'rgba(255, 255, 255, 0.05)',
                      border: isRowLoading || isHovered ? '1px solid var(--hig-tint-border)' : '1px solid var(--hig-separator)',
                      color: isRowLoading || isHovered ? '#ffb9a1' : '#d4d4d4',
                      flexShrink: 0,
                      transition: 'all 0.14s ease',
                    }}
                  >
                    {ctaLabel}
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
          borderTop: '1px solid var(--hig-separator)',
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
              background: 'var(--hig-surface-secondary)',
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
            <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--hig-label)' }}>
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

function TradePlanCardWidget({
  data,
  isMobile,
  busyAction,
  onDispatchAction,
}: {
  data: A2UITradePlanCardPropsClient;
  isMobile: boolean;
  busyAction: string | null;
  onDispatchAction: (action: A2UIActionDescriptor) => void;
}) {
  const { plan, newsSentiment, mlSignal } = data;
  const isGo = plan.verdict === 'GO';
  const isWait = plan.verdict === 'WAIT_FOR_PULLBACK';
  const isBlocked = plan.capitalProtected;
  const disabledAll = Boolean(busyAction);

  const tone = isGo
    ? {
        bg: 'var(--hig-green-soft)',
        border: 'rgba(16, 185, 129, 0.42)',
        accent: '#6ee7b7',
        pill: 'GO · A+ SETUP',
      }
    : isWait
      ? {
          bg: 'rgba(245, 158, 11, 0.12)',
          border: 'rgba(245, 158, 11, 0.42)',
          accent: '#fcd34d',
          pill: 'WAIT · PULLBACK',
        }
      : {
          bg: 'rgba(239, 68, 68, 0.1)',
          border: 'rgba(239, 68, 68, 0.36)',
          accent: '#fca5a5',
          pill: 'NO TRADE · PROTECTED',
        };

  const formatSignedPct = (v: number) => `${v >= 0 ? '+' : ''}${v}%`;

  return (
    <div
      style={{
        borderRadius: 12,
        border: `1px solid ${tone.border}`,
        background: '#0d0d10',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        gap: 0,
      }}
    >
      {/* Verdict Header */}
      <div
        style={{
          padding: isMobile ? '11px 12px' : '12px 14px',
          background: tone.bg,
          borderBottom: '1px solid var(--hig-separator)',
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 800,
                letterSpacing: '0.05em',
                padding: '3px 8px',
                borderRadius: 999,
                background: 'var(--hig-surface-secondary)',
                border: `1px solid ${tone.border}`,
                color: tone.accent,
              }}
            >
              {tone.pill}
            </span>
            <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--hig-label)' }}>
              {data.asset} ({data.horizon}) · ${data.spotPriceUsd}
            </span>
          </div>
          <span style={{ fontSize: 11, color: 'var(--hig-label-secondary)', fontWeight: 600 }}>
            Target ${plan.dailyGoal.targetUsd}/day · Conf {plan.confidenceScore}%
          </span>
        </div>
        <div style={{ fontSize: 12, color: 'var(--hig-label)', lineHeight: 1.45 }}>
          {plan.verdictReason}
        </div>
      </div>

      {/* 4 Intelligence Layer Pills */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(4, minmax(0, 1fr))',
          gap: 8,
          padding: '10px 12px',
          borderBottom: '1px solid var(--hig-separator)',
        }}
      >
        <div
          style={{
            background: 'var(--hig-surface-secondary)',
            border: '1px solid var(--hig-separator)',
            borderRadius: 8,
            padding: '7px 9px',
          }}
        >
          <div style={{ fontSize: 9.5, color: 'var(--hig-label-tertiary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Market Regime (GBDT)
          </div>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--hig-label)', marginTop: 2 }}>
            {String(plan.regime).replace(/_/g, ' ')}
          </div>
          <div style={{ fontSize: 10, color: '#64748b', marginTop: 1 }}>
            {mlSignal
              ? `OOS Band ${mlSignal.backtestSummary.horizon24h.empiricalBandCoveragePct}%`
              : `Bias ${data.directionalBias.replace(/_/g, ' ')}`}
          </div>
        </div>

        <div
          style={{
            background: newsSentiment?.shockFlag
              ? 'rgba(239, 68, 68, 0.12)'
              : 'rgba(255, 255, 255, 0.03)',
            border: newsSentiment?.shockFlag
              ? '1px solid rgba(239, 68, 68, 0.4)'
              : '1px solid var(--hig-separator)',
            borderRadius: 8,
            padding: '7px 9px',
          }}
        >
          <div style={{ fontSize: 9.5, color: 'var(--hig-label-tertiary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            News & Catalysts
          </div>
          <div
            style={{
              fontSize: 12,
              fontWeight: 700,
              color: newsSentiment?.shockFlag ? '#fca5a5' : '#f8fafc',
              marginTop: 2,
            }}
          >
            {newsSentiment
              ? newsSentiment.shockFlag
                ? 'SHOCK ALERT'
                : newsSentiment.sentimentLabel.replace(/_/g, ' ')
              : 'NEUTRAL'}
          </div>
          <div style={{ fontSize: 10, color: '#64748b', marginTop: 1 }}>
            {newsSentiment
              ? `${newsSentiment.sentimentScore >= 0 ? '+' : ''}${newsSentiment.sentimentScore} · ${newsSentiment.dominantEventType.replace(/_/g, ' ')}`
              : 'No live shocks'}
          </div>
        </div>

        <div
          style={{
            background: 'var(--hig-surface-secondary)',
            border: '1px solid var(--hig-separator)',
            borderRadius: 8,
            padding: '7px 9px',
          }}
        >
          <div style={{ fontSize: 9.5, color: 'var(--hig-label-tertiary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Pattern Edge
          </div>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--hig-label)', marginTop: 2 }}>
            {mlSignal
              ? `${formatSignedPct(mlSignal.predictedPctP15)} / ${formatSignedPct(mlSignal.predictedPctP50)} / ${formatSignedPct(mlSignal.predictedPctP85)}`
              : `${plan.sizing.netRiskRewardRatio}:1 R:R`}
          </div>
          <div style={{ fontSize: 10, color: '#64748b', marginTop: 1 }}>
            {mlSignal && mlSignal.analogs.sampleCount >= 5
              ? `${mlSignal.analogs.winRatePct}% 24h win (${mlSignal.analogs.sampleCount} analogs)`
              : `Net R:R ${plan.sizing.netRiskRewardRatio}:1`}
          </div>
        </div>

        <div
          style={{
            background: 'var(--hig-surface-secondary)',
            border: '1px solid var(--hig-separator)',
            borderRadius: 8,
            padding: '7px 9px',
          }}
        >
          <div style={{ fontSize: 9.5, color: 'var(--hig-label-tertiary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Safe Sizing
          </div>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--hig-green)', marginTop: 2 }}>
            ${plan.sizing.suggestedPositionUsd} ({plan.sizing.suggestedAssetQty} {data.asset})
          </div>
          <div style={{ fontSize: 10, color: '#64748b', marginTop: 1 }}>
            Max risk -${plan.sizing.maxLossAtStopUsd} · Est +${plan.sizing.expectedNetProfitUsd}
          </div>
        </div>
      </div>

      {/* Trade Levels + Risk Ticket */}
      <div
        style={{
          padding: '9px 12px',
          borderBottom: '1px solid var(--hig-separator)',
          display: 'flex',
          flexWrap: 'wrap',
          gap: 10,
          fontSize: 11.5,
          color: 'var(--hig-label-secondary)',
        }}
      >
        <span>
          Entry: <strong style={{ color: 'var(--hig-label)' }}>${plan.sizing.entryPriceUsd}</strong>
        </span>
        <span>
          Pullback Bid: <strong style={{ color: '#fcd34d' }}>${plan.sizing.pullbackEntryUsd}</strong>
        </span>
        <span>
          Take Profit:{' '}
          <strong style={{ color: 'var(--hig-green)' }}>
            ${plan.sizing.takeProfitUsd} (+{plan.sizing.netRewardPct}% net)
          </strong>
        </span>
        <span>
          Stop-Loss:{' '}
          <strong style={{ color: 'var(--hig-red)' }}>
            ${plan.sizing.stopLossUsd} (-{plan.sizing.riskPct}%)
          </strong>
        </span>
        <span style={{ color: 'var(--hig-label-tertiary)' }}>
          Fees est. {plan.sizing.estimatedRoundTripFeePct}%
        </span>
      </div>

      {/* 5-Gate Novice Safety Checklist */}
      <div
        style={{
          padding: '9px 12px',
          borderBottom: '1px solid var(--hig-separator)',
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
        }}
      >
        {plan.checks.map((chk) => (
          <div
            key={chk.id}
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 7,
              fontSize: 11,
              lineHeight: 1.35,
            }}
          >
            <span
              style={{
                color: chk.passed ? '#34d399' : '#f87171',
                fontWeight: 800,
                flexShrink: 0,
              }}
            >
              {chk.passed ? '✓' : '✕'}
            </span>
            <span style={{ color: 'var(--hig-label)', fontWeight: 600, flexShrink: 0 }}>{chk.label}:</span>
            <span style={{ color: 'var(--hig-label-tertiary)' }}>{chk.detail}</span>
          </div>
        ))}
      </div>

      {/* Top Scored News Headlines (if any) */}
      {newsSentiment?.headlines && newsSentiment.headlines.length > 0 && (
        <div
          style={{
            padding: '8px 12px',
            borderBottom: '1px solid var(--hig-separator)',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--hig-label-tertiary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Scored News Signals ({newsSentiment.scoringEngine === 'llm_structured' ? 'AI Catalyst Scorer' : 'Crypto Lexicon'})
          </div>
          {newsSentiment.headlines.slice(0, 3).map((h, i) => (
            <div key={i} style={{ fontSize: 11, color: 'var(--hig-label-secondary)', display: 'flex', gap: 6, alignItems: 'baseline' }}>
              <span
                style={{
                  color: h.polarity > 0.15 ? '#34d399' : h.polarity < -0.15 ? '#f87171' : '#94a3b8',
                  fontWeight: 700,
                  flexShrink: 0,
                }}
              >
                {h.polarity > 0.15 ? '▲' : h.polarity < -0.15 ? '▼' : '•'}
              </span>
              <span style={{ color: 'var(--hig-label-tertiary)', flexShrink: 0 }}>[{h.source}]</span>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {h.title}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Daily Realism + Beginner Guidance + Guarded 1-Click Execution */}
      <div
        style={{
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ fontSize: 11.5, color: 'var(--hig-label-secondary)', lineHeight: 1.45 }}>
          {plan.beginnerGuidance}
        </div>
        <div style={{ fontSize: 10.5, color: 'var(--hig-label-tertiary)', lineHeight: 1.4 }}>
          {plan.dailyGoal.realismNote}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          {plan.execution.canExecuteSwapNow && plan.execution.swapArgs ? (
            <button
              type="button"
              disabled={disabledAll}
              onClick={() =>
                onDispatchAction({
                  name: 'trade.execute_swap_plan',
                  payload: {
                    fromAsset: plan.execution.swapArgs!.fromAsset,
                    toAsset: plan.execution.swapArgs!.toAsset,
                    amount: plan.execution.swapArgs!.amount,
                    slippageBps: 100,
                  },
                })
              }
              style={{
                padding: '7px 12px',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 700,
                background: 'rgba(16, 185, 129, 0.2)',
                border: '1px solid var(--hig-green-border)',
                color: 'var(--hig-green)',
                cursor: disabledAll ? 'not-allowed' : 'pointer',
              }}
            >
              {busyAction === 'trade.execute_swap_plan'
                ? 'Executing swap…'
                : `⚡ Execute Guarded Swap (${plan.execution.swapArgs.amount} ${plan.execution.swapArgs.fromAsset} → ${plan.execution.swapArgs.toAsset})`}
            </button>
          ) : null}

          {plan.execution.canPlacePullbackLimit && plan.execution.limitOrderArgs ? (
            <button
              type="button"
              disabled={disabledAll}
              onClick={() =>
                onDispatchAction({
                  name: 'trade.place_limit_plan',
                  payload: {
                    baseAsset: data.asset,
                    quoteAsset: 'USDC',
                    price: plan.execution.limitOrderArgs!.price,
                    quantity: plan.execution.limitOrderArgs!.quantity,
                  },
                })
              }
              style={{
                padding: '7px 12px',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 600,
                background: 'rgba(245, 158, 11, 0.16)',
                border: '1px solid rgba(245, 158, 11, 0.42)',
                color: '#fcd34d',
                cursor: disabledAll ? 'not-allowed' : 'pointer',
              }}
            >
              {busyAction === 'trade.place_limit_plan'
                ? 'Placing limit…'
                : `📋 Stage Pullback Limit Buy @ $${plan.execution.limitOrderArgs.price}`}
            </button>
          ) : null}

          {isBlocked ? (
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                padding: '6px 10px',
                borderRadius: 8,
                background: 'rgba(239, 68, 68, 0.1)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                color: 'var(--hig-red)',
              }}
            >
              🛡️ Execution Locked — Capital Protection Active
            </span>
          ) : null}

          <button
            type="button"
            disabled={disabledAll}
            onClick={() =>
              onDispatchAction({
                name: 'autopilot.start',
                payload: {
                  amountUsd: Math.max(10, Math.round(plan.dailyGoal.equityUsd || 200)),
                  dailyTargetUsd: plan.dailyGoal.targetUsd || 10,
                  riskTier: 'MODERATE',
                },
              })
            }
            style={{
              padding: '7px 12px',
              borderRadius: 8,
              fontSize: 12,
              fontWeight: 700,
              background: 'rgba(56, 189, 248, 0.14)',
              border: '1px solid rgba(56, 189, 248, 0.42)',
              color: '#7dd3fc',
              cursor: disabledAll ? 'not-allowed' : 'pointer',
            }}
          >
            {busyAction === 'autopilot.start'
              ? 'Activating Autopilot…'
              : `🌊 Park $${Math.max(10, Math.round(plan.dailyGoal.equityUsd || 200))} in Safe Harbor Yield & Monitor 24/7`}
          </button>
        </div>

        <div style={{ fontSize: 10, color: '#64748b' }}>{plan.disclaimer}</div>
      </div>
    </div>
  );
}

function AutopilotCockpitWidget({
  initialCockpit,
  isMobile,
  busyAction,
  onDispatchAction,
}: {
  initialCockpit: A2UIAutopilotCockpitSnapshotClient;
  isMobile: boolean;
  busyAction: string | null;
  onDispatchAction: (action: A2UIActionDescriptor) => void;
}) {
  const [cockpit, setCockpit] = useState<A2UIAutopilotCockpitSnapshotClient>(initialCockpit);
  const [stakeAmountStr, setStakeAmountStr] = useState<string>(
    String(Math.max(10, Math.round(initialCockpit.initialDepositUsd || 200)))
  );
  const [dailyTargetStr, setDailyTargetStr] = useState<string>(
    String(initialCockpit.dailyTargetUsd || 10)
  );
  const [selectedTier, setSelectedTier] = useState<'CONSERVATIVE' | 'MODERATE' | 'AGGRESSIVE'>(
    initialCockpit.riskTier || 'MODERATE'
  );
  const [selectedProtocol, setSelectedProtocol] = useState<string>(
    initialCockpit.safeHarbor?.protocol || 'kriya'
  );
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [refreshErr, setRefreshErr] = useState<string | null>(null);

  useEffect(() => {
    setCockpit(initialCockpit);
    setStakeAmountStr(String(Math.max(10, Math.round(initialCockpit.initialDepositUsd || 200))));
    setDailyTargetStr(String(initialCockpit.dailyTargetUsd || 10));
    setSelectedTier(initialCockpit.riskTier || 'MODERATE');
    setSelectedProtocol(initialCockpit.safeHarbor?.protocol || 'kriya');
  }, [initialCockpit]);

  const disabledAll = Boolean(busyAction) || refreshing;
  const isProposal = cockpit.mode === 'proposal' || cockpit.mode === 'recalled';
  const isActive = cockpit.mode === 'active';
  const isPaused = cockpit.mode === 'paused_in_yield' || cockpit.mode === 'cooldown_24h';

  const parsedStakeUsd = Math.max(10, Number(stakeAmountStr) || cockpit.initialDepositUsd || 200);
  const parsedTargetUsd = Math.max(0.5, Number(dailyTargetStr) || cockpit.dailyTargetUsd || 10);

  const selectedVenue =
    cockpit.availableSafeHarborVenues.find((v) => v.protocol === selectedProtocol) ||
    cockpit.availableSafeHarborVenues[0] || {
      protocol: cockpit.safeHarbor.protocol,
      protocolLabel: cockpit.safeHarbor.protocolLabel,
      pairOrAsset: cockpit.safeHarbor.pairOrAsset,
      apyPct: cockpit.safeHarbor.apyPct,
      riskTier: 'low' as const,
      source: cockpit.safeHarbor.apySource,
    };

  const livePassiveDailyUsd = Number(
    ((parsedStakeUsd * (selectedVenue.apyPct / 100)) / 365.25).toFixed(4)
  );
  const livePassiveMonthlyUsd = Number(
    ((parsedStakeUsd * (selectedVenue.apyPct / 100)) / 12).toFixed(2)
  );

  const handleLiveRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshErr(null);
    try {
      const qs = new URLSearchParams({ fresh: '1' });
      if (isProposal) {
        qs.set('capitalUsd', String(parsedStakeUsd));
        qs.set('dailyTargetUsd', String(parsedTargetUsd));
        qs.set('riskTier', selectedTier);
      }
      const res = await backendFetch(`${getBackendBaseUrl()}/api/autopilot/status?${qs.toString()}`);
      const json = await res.json();
      if (res.ok && json?.ok && json?.cockpit?.kind === 'autopilot_cockpit') {
        setCockpit(json.cockpit);
      } else {
        setRefreshErr(json?.error || 'Could not refresh live telemetry right now.');
      }
    } catch {
      setRefreshErr('Network hiccup refreshing live telemetry.');
    } finally {
      setRefreshing(false);
    }
  };

  const statusTone = isActive
    ? {
        bg: 'var(--hig-green-soft)',
        border: 'rgba(16, 185, 129, 0.42)',
        accent: '#6ee7b7',
        pill: 'ACTIVE · 24/7 MONITOR',
      }
    : isPaused
      ? {
          bg: 'rgba(56, 189, 248, 0.12)',
          border: 'rgba(56, 189, 248, 0.4)',
          accent: '#7dd3fc',
          pill:
            cockpit.mode === 'cooldown_24h'
              ? '24H COOLDOWN · 100% YIELD'
              : 'PAUSED · 100% SAFE HARBOR YIELD',
        }
      : cockpit.mode === 'recalled'
        ? {
            bg: 'rgba(148, 163, 184, 0.12)',
            border: 'rgba(148, 163, 184, 0.34)',
            accent: '#cbd5e1',
            pill: 'RECALLED TO VAULT',
          }
        : {
            bg: 'rgba(245, 158, 11, 0.12)',
            border: 'rgba(245, 158, 11, 0.42)',
            accent: '#fcd34d',
            pill: 'READY TO STAKE · SAFE HARBOR + MONITOR',
          };

  const formatSignedUsd = (v: number, decimals = 4) => {
    const abs = Math.abs(v);
    const d = abs >= 1 ? 2 : decimals;
    return `${v >= 0 ? '+' : '-'}$${abs.toFixed(d)}`;
  };

  const safePct = Math.max(0, Math.min(100, cockpit.safeHarbor.allocationPct));
  const activePct = Math.max(0, 100 - safePct);

  return (
    <div
      style={{
        borderRadius: 12,
        border: `1px solid ${statusTone.border}`,
        background: '#0d0d10',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Top Status Banner */}
      <div
        style={{
          padding: isMobile ? '11px 12px' : '12px 14px',
          background: statusTone.bg,
          borderBottom: '1px solid var(--hig-separator)',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 800,
                letterSpacing: '0.05em',
                padding: '3px 8px',
                borderRadius: 999,
                background: 'var(--hig-surface-secondary)',
                border: `1px solid ${statusTone.border}`,
                color: statusTone.accent,
              }}
            >
              {statusTone.pill}
            </span>
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                padding: '2px 7px',
                borderRadius: 999,
                background: 'var(--hig-fill-tertiary)',
                color: 'var(--hig-label-secondary)',
              }}
            >
              {cockpit.paperTrade ? 'SHADOW PAPER MODE' : 'LIVE ON-CHAIN'}
            </span>
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={handleLiveRefresh}
            style={{
              padding: '4px 9px',
              borderRadius: 7,
              fontSize: 11,
              fontWeight: 600,
              background: 'var(--hig-surface-secondary)',
              border: '1px solid var(--hig-separator)',
              color: 'var(--hig-label)',
              cursor: refreshing ? 'wait' : 'pointer',
            }}
          >
            {refreshing ? 'Refreshing…' : '↻ Refresh Live'}
          </button>
        </div>

        <div style={{ fontSize: 12, color: 'var(--hig-label)', lineHeight: 1.45 }}>
          {cockpit.cioDecision.reasoningSummary}
        </div>
        {refreshErr ? (
          <div style={{ fontSize: 11, color: 'var(--hig-red)' }}>{refreshErr}</div>
        ) : null}
      </div>

      {/* 4 Live KPI Cards */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(4, minmax(0, 1fr))',
          gap: 8,
          padding: '10px 12px',
          borderBottom: '1px solid var(--hig-separator)',
        }}
      >
        <div
          style={{
            background: 'var(--hig-surface-secondary)',
            border: '1px solid var(--hig-separator)',
            borderRadius: 8,
            padding: '8px 10px',
          }}
        >
          <div style={{ fontSize: 9.5, color: 'var(--hig-label-tertiary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            {isProposal ? 'Proposed Stake' : 'Live Equity'}
          </div>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--hig-label)', marginTop: 2 }}>
            ${(isProposal ? parsedStakeUsd : cockpit.currentEquityUsd).toFixed(2)}
          </div>
          <div
            style={{
              fontSize: 10.5,
              color: cockpit.totalPnlUsd >= 0 ? '#6ee7b7' : '#fca5a5',
              marginTop: 2,
            }}
          >
            {isProposal
              ? `Goal $${parsedTargetUsd}/day`
              : `${formatSignedUsd(cockpit.totalPnlUsd)} (${cockpit.totalPnlPct >= 0 ? '+' : ''}${cockpit.totalPnlPct}%)`}
          </div>
        </div>

        <div
          style={{
            background: 'rgba(56, 189, 248, 0.06)',
            border: '1px solid rgba(56, 189, 248, 0.22)',
            borderRadius: 8,
            padding: '8px 10px',
          }}
        >
          <div style={{ fontSize: 9.5, color: '#7dd3fc', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Safe Harbor Yield
          </div>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--hig-label)', marginTop: 2 }}>
            {(isProposal ? selectedVenue.apyPct : cockpit.safeHarbor.apyPct).toFixed(2)}% APY
          </div>
          <div style={{ fontSize: 10, color: 'var(--hig-label-tertiary)', marginTop: 2 }}>
            {isProposal
              ? `~$${livePassiveDailyUsd.toFixed(3)}/day (~$${livePassiveMonthlyUsd}/mo)`
              : `Accrued ${formatSignedUsd(cockpit.accruedYieldUsd, 5)} · $${cockpit.safeHarbor.allocatedUsd.toFixed(2)} parked`}
          </div>
        </div>

        <div
          style={{
            background: 'var(--hig-surface-secondary)',
            border: '1px solid var(--hig-separator)',
            borderRadius: 8,
            padding: '8px 10px',
          }}
        >
          <div style={{ fontSize: 9.5, color: 'var(--hig-label-tertiary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Micro-Margin Engine
          </div>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--hig-green)', marginTop: 2 }}>
            {isProposal
              ? `+${cockpit.activeTrading.microMarginMinNetPct}%+ Net`
              : `${formatSignedUsd(cockpit.realizedTradePnlUsd + cockpit.unrealizedTradePnlUsd)}`}
          </div>
          <div style={{ fontSize: 10, color: 'var(--hig-label-tertiary)', marginTop: 2 }}>
            {isProposal
              ? `After ${cockpit.activeTrading.roundTripFeePct}% est. fees`
              : `${cockpit.activeTrading.openPositionsCount} open · ${cockpit.activeTrading.closedTradesCount} closed`}
          </div>
        </div>

        <div
          style={{
            background: 'var(--hig-surface-secondary)',
            border: '1px solid var(--hig-separator)',
            borderRadius: 8,
            padding: '8px 10px',
          }}
        >
          <div style={{ fontSize: 9.5, color: 'var(--hig-label-tertiary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            CIO Market Regime
          </div>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--hig-label)', marginTop: 2 }}>
            {cockpit.cioDecision.regime.replace(/_/g, ' ')}
          </div>
          <div style={{ fontSize: 10, color: 'var(--hig-label-tertiary)', marginTop: 2 }}>
            Conf {Math.round(cockpit.cioDecision.confidence * 100)}% · {safePct}% Yield / {activePct}% Trade
          </div>
        </div>
      </div>

      {/* Allocation Split Bar */}
      <div
        style={{
          padding: '8px 12px',
          borderBottom: '1px solid var(--hig-separator)',
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            fontSize: 10.5,
            color: 'var(--hig-label-secondary)',
          }}
        >
          <span>
            🌊 Safe Harbor ({isProposal ? selectedVenue.protocolLabel : cockpit.safeHarbor.protocolLabel}):{' '}
            <strong>{safePct}%</strong>
          </span>
          <span>
            ⚡ Active Micro-Margin: <strong>{activePct}%</strong>
          </span>
        </div>
        <div
          style={{
            height: 7,
            borderRadius: 999,
            background: 'var(--hig-fill-tertiary)',
            overflow: 'hidden',
            display: 'flex',
          }}
        >
          <div style={{ width: `${safePct}%`, background: '#38bdf8', transition: 'width 200ms ease' }} />
          <div style={{ width: `${activePct}%`, background: '#34d399', transition: 'width 200ms ease' }} />
        </div>
      </div>

      {/* Proposal Stake Configurator */}
      {isProposal ? (
        <div
          style={{
            padding: '10px 12px',
            borderBottom: '1px solid var(--hig-separator)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            background: 'rgba(255, 255, 255, 0.015)',
          }}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? '1fr 1fr' : '1fr 1fr 1.6fr',
              gap: 8,
            }}
          >
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 10, color: 'var(--hig-label-tertiary)', fontWeight: 600 }}>STAKE CAPITAL (USD)</span>
              <input
                {...DECIMAL_AMOUNT_INPUT_PROPS}
                value={stakeAmountStr}
                onKeyDown={blockNonDecimalKeyDown}
                onChange={(e) => setStakeAmountStr(sanitizeDecimalAmountInput(e.target.value))}
                style={{
                  background: 'rgba(0, 0, 0, 0.4)',
                  border: '1px solid var(--hig-separator)',
                  borderRadius: 7,
                  padding: '6px 9px',
                  fontSize: 12.5,
                  color: 'var(--hig-label)',
                  fontWeight: 600,
                }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 10, color: 'var(--hig-label-tertiary)', fontWeight: 600 }}>DAILY GOAL (USD)</span>
              <input
                {...DECIMAL_AMOUNT_INPUT_PROPS}
                value={dailyTargetStr}
                onKeyDown={blockNonDecimalKeyDown}
                onChange={(e) => setDailyTargetStr(sanitizeDecimalAmountInput(e.target.value))}
                style={{
                  background: 'rgba(0, 0, 0, 0.4)',
                  border: '1px solid var(--hig-separator)',
                  borderRadius: 7,
                  padding: '6px 9px',
                  fontSize: 12.5,
                  color: 'var(--hig-label)',
                  fontWeight: 600,
                }}
              />
            </label>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                gridColumn: isMobile ? '1 / -1' : undefined,
              }}
            >
              <span style={{ fontSize: 10, color: 'var(--hig-label-tertiary)', fontWeight: 600 }}>RISK TIER & SAFE HARBOR FLOOR</span>
              <div style={{ display: 'flex', gap: 5 }}>
                {(
                  [
                    { id: 'CONSERVATIVE', label: 'Conservative (75% Yield)' },
                    { id: 'MODERATE', label: 'Moderate (50% Yield)' },
                    { id: 'AGGRESSIVE', label: 'Aggressive (30% Yield)' },
                  ] as const
                ).map((t) => {
                  const active = selectedTier === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSelectedTier(t.id)}
                      style={{
                        flex: 1,
                        padding: '6px 6px',
                        borderRadius: 7,
                        fontSize: 10.5,
                        fontWeight: 700,
                        background: active ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                        border: active
                          ? '1px solid rgba(56, 189, 248, 0.55)'
                          : '1px solid var(--hig-separator)',
                        color: active ? '#7dd3fc' : '#cbd5e1',
                        cursor: 'pointer',
                      }}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Safe Harbor Protocol Picker */}
          {cockpit.availableSafeHarborVenues.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span style={{ fontSize: 10, color: 'var(--hig-label-tertiary)', fontWeight: 600 }}>
                SAFE HARBOR LIQUIDITY PROTOCOL (EARNS WHILE IDLE)
              </span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {cockpit.availableSafeHarborVenues.slice(0, 5).map((v) => {
                  const active = selectedProtocol === v.protocol;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setSelectedProtocol(v.protocol)}
                      style={{
                        padding: '5px 9px',
                        borderRadius: 8,
                        fontSize: 11,
                        fontWeight: 600,
                        background: active ? 'var(--hig-green-soft)' : 'rgba(255, 255, 255, 0.03)',
                        border: active
                          ? '1px solid var(--hig-green-border)'
                          : '1px solid var(--hig-separator)',
                        color: active ? '#6ee7b7' : '#cbd5e1',
                        cursor: 'pointer',
                      }}
                    >
                      {v.protocolLabel} · {v.pairOrAsset} ({v.apyPct}% APY)
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Open Micro-Margin Positions */}
      {cockpit.openPositions.length > 0 ? (
        <div
          style={{
            padding: '9px 12px',
            borderBottom: '1px solid var(--hig-separator)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--hig-label-tertiary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Active Monitored Positions (Fast Risk Watchdog)
          </div>
          {cockpit.openPositions.map((pos) => (
            <div
              key={pos.id}
              style={{
                background: 'var(--hig-green-soft)',
                border: '1px solid var(--hig-green-border)',
                borderRadius: 8,
                padding: '7px 10px',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                fontSize: 11.5,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 700, color: 'var(--hig-label)' }}>
                  {pos.symbol} · ${pos.allocatedUsd.toFixed(2)} ({pos.quantity} {pos.symbol})
                  {pos.profitLockArmed ? (
                    <span
                      style={{
                        marginLeft: 6,
                        fontSize: 10,
                        padding: '1px 6px',
                        borderRadius: 999,
                        background: 'rgba(16, 185, 129, 0.2)',
                        color: 'var(--hig-green)',
                      }}
                    >
                      🔒 PROFIT LOCK
                    </span>
                  ) : null}
                </span>
                <span style={{ fontWeight: 700, color: pos.unrealizedPnlUsd >= 0 ? '#6ee7b7' : '#fca5a5' }}>
                  {formatSignedUsd(pos.unrealizedPnlUsd)} ({pos.unrealizedPnlPct >= 0 ? '+' : ''}
                  {pos.unrealizedPnlPct}%)
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 10.5, color: 'var(--hig-label-tertiary)' }}>
                <span>Entry ${pos.entryPriceUsd}</span>
                <span>Live ${pos.currentPriceUsd}</span>
                <span style={{ color: 'var(--hig-green)' }}>TP ${pos.takeProfitUsd}</span>
                <span style={{ color: '#fcd34d' }}>Trail SL ${pos.trailingStopUsd}</span>
                <span style={{ color: 'var(--hig-red)' }}>Hard SL ${pos.hardStopUsd}</span>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* Live Watchlist Micro-Margin Scanner */}
      {cockpit.watchlist.length > 0 ? (
        <div
          style={{
            padding: '9px 12px',
            borderBottom: '1px solid var(--hig-separator)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--hig-label-tertiary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Live Sui Positive-Margin Watchlist Scan
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr',
              gap: 6,
            }}
          >
            {cockpit.watchlist.slice(0, 4).map((w) => (
              <div
                key={w.symbol}
                style={{
                  background: w.qualifiesForMicroMargin
                    ? 'var(--hig-green-soft)'
                    : 'rgba(255, 255, 255, 0.025)',
                  border: w.qualifiesForMicroMargin
                    ? '1px solid var(--hig-green-border)'
                    : '1px solid var(--hig-separator)',
                  borderRadius: 8,
                  padding: '6px 9px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5 }}>
                  <span style={{ fontWeight: 700, color: 'var(--hig-label)' }}>
                    {w.symbol} · ${w.spotPriceUsd}
                  </span>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 700,
                      color: w.qualifiesForMicroMargin ? '#6ee7b7' : '#94a3b8',
                    }}
                  >
                    {w.qualifiesForMicroMargin
                      ? `✓ +${w.netEdgeAfterFeesPct}% net`
                      : `SAFE HARBOR (${w.netEdgeAfterFeesPct >= 0 ? '+' : ''}${w.netEdgeAfterFeesPct}%)`}
                  </span>
                </div>
                <div style={{ fontSize: 10, color: 'var(--hig-label-tertiary)', lineHeight: 1.35 }}>
                  {w.mlRegime.replace(/_/g, ' ')}
                  {w.newsShock ? ' · ⚠ NEWS SHOCK' : ''} · {w.reason}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Recently Closed Trades */}
      {cockpit.recentClosedPositions.length > 0 ? (
        <div
          style={{
            padding: '8px 12px',
            borderBottom: '1px solid var(--hig-separator)',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--hig-label-tertiary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Settled Trades (Swept Back to Safe Harbor)
          </div>
          {cockpit.recentClosedPositions.slice(0, 3).map((pos) => (
            <div
              key={pos.id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 8,
                fontSize: 11,
                color: 'var(--hig-label-secondary)',
              }}
            >
              <span>
                <strong>{pos.symbol}</strong> (${pos.allocatedUsd.toFixed(2)}) —{' '}
                <span style={{ color: 'var(--hig-label-tertiary)' }}>{pos.exitReason || 'Closed'}</span>
              </span>
              <span
                style={{
                  fontWeight: 700,
                  flexShrink: 0,
                  color: (pos.realizedPnlUsd ?? 0) >= 0 ? '#6ee7b7' : '#fca5a5',
                }}
              >
                {formatSignedUsd(pos.realizedPnlUsd ?? 0)}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {/* Realism Note + Sovereign Controls */}
      <div
        style={{
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ fontSize: 11, color: 'var(--hig-label-secondary)', lineHeight: 1.45 }}>
          {cockpit.dailyGoalRealismNote}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          {isProposal ? (
            <button
              type="button"
              disabled={disabledAll}
              onClick={() =>
                onDispatchAction({
                  name: 'autopilot.start',
                  payload: {
                    amountUsd: parsedStakeUsd,
                    dailyTargetUsd: parsedTargetUsd,
                    riskTier: selectedTier,
                    safeHarborProtocol: selectedProtocol,
                  },
                })
              }
              style={{
                padding: '8px 14px',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 700,
                background: 'var(--hig-green-soft)',
                border: '1px solid var(--hig-green-border)',
                color: 'var(--hig-green)',
                cursor: disabledAll ? 'not-allowed' : 'pointer',
              }}
            >
              {busyAction === 'autopilot.start'
                ? 'Staking & Activating Autopilot…'
                : `⚡ Stake $${parsedStakeUsd} & Activate Autopilot (${selectedVenue.apyPct}% Safe Harbor + 24/7 Monitor)`}
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={disabledAll}
                onClick={() =>
                  onDispatchAction({
                    name: 'autopilot.scan_now',
                    payload: { sessionId: cockpit.sessionId },
                  })
                }
                style={{
                  padding: '7px 12px',
                  borderRadius: 8,
                  fontSize: 11.5,
                  fontWeight: 700,
                  background: 'var(--hig-green-soft)',
                  border: '1px solid var(--hig-green-border)',
                  color: 'var(--hig-green)',
                  cursor: disabledAll ? 'not-allowed' : 'pointer',
                }}
              >
                {busyAction === 'autopilot.scan_now' ? 'Scanning…' : '🔍 Scan Margin Now'}
              </button>

              {isActive ? (
                <button
                  type="button"
                  disabled={disabledAll}
                  onClick={() =>
                    onDispatchAction({
                      name: 'autopilot.pause_to_yield',
                      payload: { sessionId: cockpit.sessionId },
                    })
                  }
                  style={{
                    padding: '7px 12px',
                    borderRadius: 8,
                    fontSize: 11.5,
                    fontWeight: 600,
                    background: 'rgba(56, 189, 248, 0.14)',
                    border: '1px solid rgba(56, 189, 248, 0.42)',
                    color: '#7dd3fc',
                    cursor: disabledAll ? 'not-allowed' : 'pointer',
                  }}
                >
                  {busyAction === 'autopilot.pause_to_yield'
                    ? 'Moving to Yield…'
                    : '🌊 Pause to 100% Safe Harbor Yield'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={disabledAll}
                  onClick={() =>
                    onDispatchAction({
                      name: 'autopilot.resume',
                      payload: { sessionId: cockpit.sessionId },
                    })
                  }
                  style={{
                    padding: '7px 12px',
                    borderRadius: 8,
                    fontSize: 11.5,
                    fontWeight: 600,
                    background: 'var(--hig-green-soft)',
                    border: '1px solid var(--hig-green-border)',
                    color: 'var(--hig-green)',
                    cursor: disabledAll ? 'not-allowed' : 'pointer',
                  }}
                >
                  {busyAction === 'autopilot.resume' ? 'Resuming…' : '▶ Resume 24/7 Monitor'}
                </button>
              )}

              <button
                type="button"
                disabled={disabledAll}
                onClick={() =>
                  onDispatchAction({
                    name: 'autopilot.recall',
                    payload: { sessionId: cockpit.sessionId },
                  })
                }
                style={{
                  padding: '7px 12px',
                  borderRadius: 8,
                  fontSize: 11.5,
                  fontWeight: 600,
                  background: 'rgba(239, 68, 68, 0.12)',
                  border: '1px solid rgba(239, 68, 68, 0.36)',
                  color: 'var(--hig-red)',
                  cursor: disabledAll ? 'not-allowed' : 'pointer',
                }}
              >
                {busyAction === 'autopilot.recall' ? 'Recalling…' : '↩ Recall 100% to Vault'}
              </button>
            </>
          )}
        </div>

        <div style={{ fontSize: 10, color: '#64748b' }}>{cockpit.disclaimer}</div>
      </div>
    </div>
  );
}
