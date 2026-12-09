import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../auth/auth.guard.js';
import { currentUser, requireUser } from '../auth/user-context.js';
import { NftKioskService } from './nft-kiosk.service.js';
import {
  NftArtworkStorageService,
  type UploadArtworkFileInput,
} from './nft-artwork-storage.service.js';
import {
  buildDiceBearUrl,
  buildNftArtStudioPayload,
  normalizeDiceBearStyle,
  unwrapDiceBearReducedMotionSvg,
  type DiceBearBackgroundFill,
  type DiceBearCategoryId,
  type DiceBearFormat,
} from './dicebear-catalog.js';
import {
  buildDiceBearExpressionFrameUrl,
  buildExpressionPresetsPayload,
  fetchDiceBearAssetOverIpv4,
  normalizeExpressionPreset,
  renderDiceBearExpressionSvg,
  resolveExpressionFramesForStyle,
} from './dicebear-expression-animator.js';
import type { NftTemplateKind } from './nft-template-registry.js';

/**
 * Minimal Browser Display & Binary Artwork Upload Controller (`GET /api/nft-studio/*`).
 *
 * Architectural invariant (Layer 4 — Zero Mutating NFT/Kiosk REST):
 * ALL NFT contract authoring, minting, Kiosk custody, manipulation, domain actions,
 * listings, purchases, transfers, profit withdrawals, and burns execute strictly
 * as MCP tools through `iwallet-wallet-kiosk-launch-mcp`.
 * Only binary custom artwork image hosting (`POST /api/nft-studio/art/upload`) is exposed
 * here so browsers can host custom NFT images to durable HTTPS URLs for Sui Display V2.
 */
@Controller('api/nft-studio')
export class NftController {
  constructor(
    private readonly nftKiosk: NftKioskService,
    private readonly artStorage: NftArtworkStorageService
  ) {}

  private wrapError(err: unknown): never {
    if (err instanceof HttpException) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new HttpException({ ok: false, error: message }, 400);
  }

  @Public()
  @Get('templates')
  async listTemplates() {
    try {
      const data = await this.nftKiosk.listTemplates();
      return { ok: true, ...data };
    } catch (err) {
      this.wrapError(err);
    }
  }

  @Public()
  @Get('art-styles')
  async listArtStyles(
    @Query('templateKind') templateKind?: string,
    @Query('categoryId') categoryId?: string,
    @Query('style') style?: string,
    @Query('collectionName') collectionName?: string,
    @Query('seedPrefix') seedPrefix?: string,
    @Query('format') format?: string,
    @Query('animated') animated?: string
  ) {
    try {
      const studio = buildNftArtStudioPayload({
        templateKind: (templateKind as NftTemplateKind) || 'collectible_pfp',
        categoryId: (categoryId as DiceBearCategoryId | 'recommended' | 'animated') || undefined,
        style,
        collectionName,
        seedPrefix,
        format: format === 'png' ? ('png' as DiceBearFormat) : 'svg',
        animated: animated === 'false' ? false : true,
      });
      return { ok: true, studio };
    } catch (err) {
      this.wrapError(err);
    }
  }

  @Post('art/upload')
  @HttpCode(200)
  async uploadArtwork(@Req() req: Request, @Body() body: { files?: UploadArtworkFileInput[] }) {
    try {
      const user = requireUser();
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0]!.trim();
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0]!.trim();
      const origin = host ? `${proto}://${host}` : undefined;
      const res = await this.artStorage.uploadBatch(user, body?.files || [], origin);
      return { ok: true, ...res };
    } catch (err) {
      this.wrapError(err);
    }
  }

  @Public()
  @Get('art/file/:key')
  async serveLocalArtFile(@Param('key') key: string, @Res() res: Response) {
    const file = await this.artStorage.readLocalFallbackFile(key);
    if (!file) {
      res.status(404).json({ ok: false, error: 'Artwork file not found' });
      return;
    }
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (file.mimeType === 'image/svg+xml') {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; img-src data:"
      );
    }
    res.status(200).send(file.buffer);
  }

  @Public()
  @Get('art/expression-presets')
  async getExpressionPresets(@Query('style') style?: string) {
    try {
      return {
        ok: true,
        ...buildExpressionPresetsPayload(style),
      };
    } catch (err) {
      this.wrapError(err);
    }
  }

  @Public()
  @Get('art/dicebear-expression-frames/:style')
  async getAnimatedExpressionFrameManifest(
    @Param('style') rawStyle: string,
    @Query('seed') seed?: string,
    @Query('preset') preset?: string,
    @Query('frames') rawFrames?: string,
    @Query('backgroundColor') backgroundColor?: string | string[],
    @Query('backgroundColorFill') backgroundColorFill?: string
  ) {
    const strippedStyle = String(rawStyle || '').replace(/\.svg$/i, '');
    const cleanStyle = normalizeDiceBearStyle(strippedStyle) || 'avataaars';
    const cleanSeed = String(seed || 'iwallet-nft').trim() || 'iwallet-nft';
    const normalizedPreset = normalizeExpressionPreset(preset);
    const normalizedBg = Array.isArray(backgroundColor)
      ? backgroundColor.join(',')
      : backgroundColor || '';
    const bgFill: DiceBearBackgroundFill =
      backgroundColorFill === 'radial'
        ? 'radial'
        : backgroundColorFill === 'linear'
          ? 'linear'
          : 'solid';

    let customFrames: Array<Record<string, string>> | undefined;
    if (rawFrames && rawFrames.trim()) {
      try {
        const parsed = JSON.parse(rawFrames);
        if (Array.isArray(parsed)) {
          customFrames = parsed.filter((x) => x && typeof x === 'object');
        }
      } catch {
        // ignore malformed JSON
      }
    }

    const frames =
      !normalizedPreset && (!customFrames || customFrames.length < 2)
        ? [{ label: 'Idle', weight: 1, params: {} as Record<string, string> }]
        : resolveExpressionFramesForStyle({
            style: cleanStyle,
            preset: normalizedPreset || 'wink_smile',
            customFrames,
          });

    return {
      ok: true,
      style: cleanStyle,
      seed: cleanSeed,
      preset: customFrames?.length ? 'custom' : normalizedPreset || 'idle',
      frames: frames.map((f, idx) => {
        const qs = new URLSearchParams();
        qs.set('seed', cleanSeed);
        if (normalizedBg) {
          qs.set('backgroundColor', normalizedBg);
          qs.set('backgroundColorFill', bgFill);
        }
        if (Object.keys(f.params).length > 0) {
          qs.set('p', JSON.stringify(f.params));
        }
        return {
          index: idx,
          label: f.label || `Frame ${idx + 1}`,
          weight: f.weight ?? 1,
          params: f.params,
          url: `/api/nft-studio/art/dicebear-frame/${cleanStyle}.svg?${qs.toString()}`,
        };
      }),
    };
  }

  @Public()
  @Get('art/dicebear-frame/:style')
  async serveSingleDiceBearExpressionFrame(
    @Param('style') rawStyle: string,
    @Query('seed') seed?: string,
    @Query('p') rawParams?: string,
    @Query('backgroundColor') backgroundColor?: string | string[],
    @Query('backgroundColorFill') backgroundColorFill?: string,
    @Res() res?: Response
  ) {
    const strippedStyle = String(rawStyle || '').replace(/\.svg$/i, '');
    const cleanStyle = normalizeDiceBearStyle(strippedStyle) || 'avataaars';
    const normalizedBg = Array.isArray(backgroundColor)
      ? backgroundColor.join(',')
      : backgroundColor || undefined;
    const bgFill: DiceBearBackgroundFill =
      backgroundColorFill === 'radial'
        ? 'radial'
        : backgroundColorFill === 'linear'
          ? 'linear'
          : 'solid';

    const safeParams: Record<string, string> = {};
    if (rawParams && rawParams.trim()) {
      try {
        const parsed = JSON.parse(rawParams);
        if (parsed && typeof parsed === 'object') {
          for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            const key = String(k || '').trim();
            const val = String(v || '').trim();
            if (/^[a-zA-Z0-9_]{2,36}$/.test(key) && /^[a-zA-Z0-9_-]{1,40}$/.test(val)) {
              safeParams[key] = val;
            }
          }
        }
      } catch {
        // ignore invalid json
      }
    }

    const upstreamUrl = buildDiceBearExpressionFrameUrl({
      style: cleanStyle,
      seed: seed || 'iwallet-nft',
      frameParams: safeParams,
      backgroundColor: normalizedBg,
      backgroundFill: bgFill,
    });

    try {
      const asset = await fetchDiceBearAssetOverIpv4(upstreamUrl);
      res!.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      res!.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
      res!.setHeader('Access-Control-Allow-Origin', '*');
      res!.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res!.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; img-src data:"
      );
      res!.status(200).send(asset.buffer);
    } catch {
      res!.redirect(302, upstreamUrl);
    }
  }

  @Public()
  @Get('art/dicebear-expression/:style')
  async renderAnimatedExpressionAvatar(
    @Param('style') rawStyle: string,
    @Query('seed') seed?: string,
    @Query('preset') preset?: string,
    @Query('frames') rawFrames?: string,
    @Query('motion') motion?: string,
    @Query('speed') speed?: string,
    @Query('backgroundColor') backgroundColor?: string | string[],
    @Query('backgroundColorFill') backgroundColorFill?: string,
    @Res() res?: Response
  ) {
    const strippedStyle = String(rawStyle || '').replace(/\.svg$/i, '');
    const cleanStyle = normalizeDiceBearStyle(strippedStyle) || 'avataaars';
    const normalizedBg = Array.isArray(backgroundColor)
      ? backgroundColor.join(',')
      : backgroundColor || undefined;
    const bgFill: DiceBearBackgroundFill =
      backgroundColorFill === 'radial'
        ? 'radial'
        : backgroundColorFill === 'linear'
          ? 'linear'
          : 'solid';

    let customFrames: Array<Record<string, string>> | undefined;
    if (rawFrames && rawFrames.trim()) {
      try {
        const parsed = JSON.parse(rawFrames);
        if (Array.isArray(parsed)) {
          customFrames = parsed.filter((x) => x && typeof x === 'object');
        }
      } catch {
        // Ignore malformed custom frames JSON and fall back to preset
      }
    }

    try {
      const rendered = await renderDiceBearExpressionSvg({
        style: cleanStyle,
        seed: seed || 'iwallet-nft',
        preset: preset || 'wink_smile',
        customFrames,
        motion: motion || 'still',
        speed: speed ? Number(speed) : 1,
        backgroundColor: normalizedBg,
        backgroundFill: bgFill,
      });

      res!.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      res!.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
      res!.setHeader('Access-Control-Allow-Origin', '*');
      res!.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res!.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; img-src data:"
      );
      res!.setHeader('X-Expression-Frames', String(rendered.frameCount));
      res!.setHeader('X-Expression-Preset', rendered.preset);
      res!.status(200).send(rendered.svg);
    } catch {
      const fallbackUrl = buildDiceBearUrl({
        style: cleanStyle,
        seed: seed || 'iwallet-nft',
        format: 'svg',
        animated: false,
        backgroundColor: normalizedBg,
        backgroundFill: bgFill,
      });
      res!.redirect(302, fallbackUrl);
    }
  }

  @Public()
  @Get('art/dicebear/:style/:format')
  async proxyDiceBearPreview(
    @Param('style') rawStyle: string,
    @Param('format') rawFormat: string,
    @Query('seed') seed?: string,
    @Query('backgroundColor') backgroundColor?: string | string[],
    @Query('backgroundColorFill') backgroundColorFill?: string,
    @Query('animation') animation?: string,
    @Query('animationSpeed') animationSpeed?: string,
    @Res() res?: Response
  ) {
    const cleanStyle = normalizeDiceBearStyle(rawStyle) || 'voxel-art';
    const format: DiceBearFormat = rawFormat === 'png' ? 'png' : 'svg';
    const isAnimated = format === 'svg' && animation !== 'false';
    const parsedSpeed = animationSpeed ? Number(animationSpeed) : undefined;
    const normalizedBg = Array.isArray(backgroundColor)
      ? backgroundColor.join(',')
      : backgroundColor || undefined;
    const upstreamUrl = buildDiceBearUrl({
      style: cleanStyle,
      seed: seed || 'iwallet-nft',
      format,
      animated: isAnimated,
      ...(parsedSpeed && Number.isFinite(parsedSpeed) ? { animationSpeed: parsedSpeed } : {}),
      backgroundColor: normalizedBg,
      backgroundFill:
        backgroundColorFill === 'radial'
          ? ('radial' as DiceBearBackgroundFill)
          : backgroundColorFill === 'linear'
            ? ('linear' as DiceBearBackgroundFill)
            : ('solid' as DiceBearBackgroundFill),
    });

    try {
      const asset = await fetchDiceBearAssetOverIpv4(upstreamUrl);
      const bodyBuffer =
        isAnimated && asset.contentType.includes('svg')
          ? Buffer.from(unwrapDiceBearReducedMotionSvg(asset.buffer.toString('utf8')), 'utf8')
          : asset.buffer;
      res!.setHeader('Content-Type', asset.contentType);
      res!.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
      res!.setHeader('Access-Control-Allow-Origin', '*');
      res!.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      if (asset.contentType.includes('svg')) {
        res!.setHeader(
          'Content-Security-Policy',
          "default-src 'none'; style-src 'unsafe-inline'; img-src data:"
        );
      }
      res!.status(200).send(bodyBuffer);
    } catch {
      res!.redirect(302, upstreamUrl);
    }
  }

  @Public()
  @Get('marketplace')
  async browseMarketplace(
    @Query('collection') collection?: string,
    @Query('search') search?: string,
    @Query('limit') limit?: string
  ) {
    try {
      const data = await this.nftKiosk.browseMarketplace(
        {
          collectionRef: collection,
          search,
          limit: limit ? Number(limit) : undefined,
        },
        currentUser()
      );
      return { ok: true, ...data };
    } catch (err) {
      this.wrapError(err);
    }
  }

  @Public()
  @Get('external-listings')
  async discoverExternalListings(
    @Query('nftType') nftType?: string,
    @Query('kiosk') sellerKioskId?: string,
    @Query('search') search?: string,
    @Query('limit') limit?: string
  ) {
    try {
      const data = await this.nftKiosk.discoverExternalListings({
        nftType,
        sellerKioskId,
        search,
        limit: limit ? Number(limit) : undefined,
      });
      return { ok: true, ...data };
    } catch (err) {
      this.wrapError(err);
    }
  }

  @Public()
  @Get('collections/:id')
  async getCollectionDetail(
    @Param('id') id: string,
    @Query('quantity') quantity?: string,
    @Query('limit') limit?: string
  ) {
    try {
      const data = await this.nftKiosk.getCollectionDetail(id, currentUser(), {
        quantity: quantity ? Number(quantity) : undefined,
        includeItemsLimit: limit ? Number(limit) : undefined,
      });
      return { ok: true, ...data };
    } catch (err) {
      this.wrapError(err);
    }
  }

  @Get('portfolio')
  async getPortfolio() {
    try {
      const user = requireUser();
      const data = await this.nftKiosk.getPortfolio(user);
      return { ok: true, ...data };
    } catch (err) {
      this.wrapError(err);
    }
  }
}
