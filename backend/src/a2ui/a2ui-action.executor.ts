import { normalizePublicProjectUrl } from '../nft/nft-template-compiler.js';
import { sanitizeSelectedNftArtwork } from '../agent/agent.service.js';
import type { A2UIActionEnvelope } from './a2ui.types.js';

export interface MappedMcpToolCall {
  toolName: 'mint_nft' | 'launch_nft_collection' | 'update_nft_collection';
  toolArgs: Record<string, unknown>;
  userSummary: string;
}

function asTrimmedString(val: unknown, maxLen = 200): string {
  return typeof val === 'string' ? val.trim().slice(0, maxLen) : '';
}

function asBoundedNumber(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function extractArtworkToolArgs(rawArtwork: unknown): Record<string, unknown> {
  const sanitized = sanitizeSelectedNftArtwork(rawArtwork);
  if (!sanitized) return {};

  if (sanitized.mode === 'upload' && sanitized.customImageUrls?.length) {
    return {
      customImageUrls: sanitized.customImageUrls,
    };
  }

  return {
    ...(sanitized.dicebearStyle ? { dicebearStyle: sanitized.dicebearStyle } : {}),
    ...(sanitized.dicebearSeedPrefix ? { dicebearSeedPrefix: sanitized.dicebearSeedPrefix } : {}),
    ...(sanitized.dicebearEditionSeeds?.length
      ? { dicebearEditionSeeds: sanitized.dicebearEditionSeeds }
      : {}),
    ...(sanitized.dicebearPaletteId ? { dicebearPaletteId: sanitized.dicebearPaletteId } : {}),
    ...(sanitized.dicebearBackground ? { dicebearBackground: sanitized.dicebearBackground } : {}),
    ...(sanitized.dicebearFormat ? { dicebearFormat: sanitized.dicebearFormat } : {}),
    ...(sanitized.dicebearAnimated !== undefined ? { dicebearAnimated: sanitized.dicebearAnimated } : {}),
    ...(sanitized.expressionPreset ? { expressionPreset: sanitized.expressionPreset } : {}),
    ...(sanitized.expressionMotion ? { expressionMotion: sanitized.expressionMotion } : {}),
    ...(typeof sanitized.expressionSpeed === 'number'
      ? { expressionSpeed: sanitized.expressionSpeed }
      : {}),
    ...(sanitized.expressionCustomFrames?.length
      ? { expressionCustomFrames: sanitized.expressionCustomFrames }
      : {}),
  };
}

/**
 * Deterministically maps a validated A2UI v1.0 `renderer_to_agent` action envelope directly
 * to a canonical iWallet MCP tool call — zero LLM prompt re-parsing, zero dropped parameters.
 */
export function mapA2UIActionToMcpTool(envelope: A2UIActionEnvelope): MappedMcpToolCall | null {
  const ctx = envelope.context || {};
  const form =
    ctx.form && typeof ctx.form === 'object' && !Array.isArray(ctx.form)
      ? (ctx.form as Record<string, unknown>)
      : ctx;
  const artwork = ctx.artwork;

  switch (envelope.actionName) {
    case 'nft.mint': {
      const name = asTrimmedString(form.name, 96);
      const description = asTrimmedString(form.description, 400);
      const tier = asTrimmedString(form.tier, 48) || 'Standard';
      const quantity = Math.floor(asBoundedNumber(form.quantity, 1, 10, 1));
      const recipientAddress = asTrimmedString(form.recipientAddress, 120);
      const collectionRef = asTrimmedString(form.collectionRef || ctx.collectionRef, 120);
      const lockInKiosk = Boolean(form.lockInKiosk);
      const rawUrl = asTrimmedString(form.projectUrl || form.website, 300);
      const projectUrl = normalizePublicProjectUrl(rawUrl);
      if (rawUrl && !projectUrl) {
        throw new Error(
          'Please enter a valid public project or organization website URL (e.g. https://yourproject.xyz) or leave it blank.'
        );
      }
      const artArgs = extractArtworkToolArgs(artwork);
      const rawArtObj = artwork && typeof artwork === 'object' ? (artwork as Record<string, unknown>) : null;
      if (rawArtObj?.mode === 'upload' && !artArgs.customImageUrls) {
        throw new Error(
          'Please upload an image or add a direct image URL in the My Picture / URL tab before minting.'
        );
      }

      const toolArgs: Record<string, unknown> = {
        ...(collectionRef ? { collectionRef } : {}),
        ...(name ? { name } : {}),
        ...(description ? { description } : {}),
        tier,
        quantity,
        ...(recipientAddress ? { recipientAddress } : { lockInKiosk }),
        ...(projectUrl ? { projectUrl, website: projectUrl } : {}),
        ...artArgs,
      };

      const label = name ? `"${name}"` : `${quantity > 1 ? `${quantity} NFTs` : 'an NFT'}`;
      const toSuffix = recipientAddress ? ` to ${recipientAddress}` : '';
      const linkSuffix = projectUrl ? ` (${projectUrl})` : '';
      return {
        toolName: 'mint_nft',
        toolArgs,
        userSummary: `Mint ${quantity > 1 && name ? `${quantity}x ` : ''}${label}${toSuffix}${linkSuffix}`,
      };
    }

    case 'nft.launch_collection': {
      const name = asTrimmedString(form.name, 96);
      if (!name) {
        throw new Error('Please enter a Collection / Drop Name before launching.');
      }
      const symbol = asTrimmedString(form.symbol, 16).toUpperCase();
      const description = asTrimmedString(form.description, 400);
      const templateKind = asTrimmedString(form.templateKind, 32) || 'collectible_pfp';
      const maxSupply = Math.floor(asBoundedNumber(form.maxSupply, 0, 1_000_000, 100));
      const mintPriceSui = asBoundedNumber(form.mintPriceSui, 0, 100_000, 0);
      const royaltyPct = asBoundedNumber(form.royaltyPct, 0, 25, 5);
      const isSoulbound = templateKind === 'soulbound_badge';
      const lockInKioskDefault = isSoulbound ? false : Boolean(form.lockInKioskDefault);
      const mutableMetadata = form.mutableMetadata !== false;
      const rawUrl = asTrimmedString(form.projectUrl || form.website, 300);
      const projectUrl = normalizePublicProjectUrl(rawUrl);
      if (rawUrl && !projectUrl) {
        throw new Error(
          'Please enter a valid public company, DAO, or project website URL (e.g. https://acme.xyz) or leave it blank.'
        );
      }
      const artArgs = extractArtworkToolArgs(artwork);
      const rawArtObj = artwork && typeof artwork === 'object' ? (artwork as Record<string, unknown>) : null;
      if (rawArtObj?.mode === 'upload' && !artArgs.customImageUrls) {
        throw new Error(
          'Please upload your collection image(s) or add a direct image URL before launching.'
        );
      }

      const toolArgs: Record<string, unknown> = {
        name,
        ...(symbol ? { symbol } : {}),
        ...(description ? { description } : {}),
        templateKind,
        maxSupply,
        mintPriceSui,
        royaltyPct: isSoulbound ? 0 : royaltyPct,
        lockInKioskDefault,
        mutableMetadata,
        ...(isSoulbound ? { transferable: false } : {}),
        ...(projectUrl ? { projectUrl, website: projectUrl } : {}),
        ...artArgs,
      };

      const linkSuffix = projectUrl ? ` (${projectUrl})` : '';
      return {
        toolName: 'launch_nft_collection',
        toolArgs,
        userSummary: `Launch "${name}"${symbol ? ` ($${symbol})` : ''} NFT collection${linkSuffix}`,
      };
    }

    case 'nft.update_collection': {
      const collectionRef = asTrimmedString(form.collectionRef || ctx.collectionRef, 120);
      if (!collectionRef) {
        throw new Error('Missing collectionRef for collection update.');
      }
      const rawUrl = asTrimmedString(form.projectUrl || form.website, 300);
      const projectUrl = rawUrl ? normalizePublicProjectUrl(rawUrl) : null;
      if (rawUrl && !projectUrl) {
        throw new Error('Please enter a valid public project website URL (e.g. https://acme.xyz).');
      }
      const toolArgs: Record<string, unknown> = {
        collectionRef,
        ...(form.description !== undefined ? { description: asTrimmedString(form.description, 400) } : {}),
        ...(projectUrl ? { projectUrl, website: projectUrl } : {}),
        ...(form.mintPaused !== undefined ? { mintPaused: Boolean(form.mintPaused) } : {}),
        ...(form.mintPriceSui !== undefined
          ? { mintPriceSui: asBoundedNumber(form.mintPriceSui, 0, 100_000, 0) }
          : {}),
        ...(form.royaltyPct !== undefined
          ? { royaltyPct: asBoundedNumber(form.royaltyPct, 0, 25, 5) }
          : {}),
      };
      return {
        toolName: 'update_nft_collection',
        toolArgs,
        userSummary: `Update NFT collection "${collectionRef}"${projectUrl ? ` website to ${projectUrl}` : ''}`,
      };
    }

    case 'nft.select_collection':
    case 'nft.open_launch_studio':
    case 'surface.dismiss':
      return null;
  }
}
