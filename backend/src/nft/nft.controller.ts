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
import { requireUser } from '../auth/user-context.js';
import { NftKioskService } from './nft-kiosk.service.js';
import {
  NftArtworkStorageService,
  type UploadArtworkFileInput,
} from './nft-artwork-storage.service.js';
import {
  buildNftArtStudioPayload,
  type DiceBearCategoryId,
  type DiceBearFormat,
} from './dicebear-catalog.js';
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
    if (file.mimeType === 'image/svg+xml') {
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    }
    res.status(200).send(file.buffer);
  }

  @Public()
  @Get('marketplace')
  async browseMarketplace(
    @Query('collection') collection?: string,
    @Query('search') search?: string,
    @Query('limit') limit?: string
  ) {
    try {
      const data = await this.nftKiosk.browseMarketplace({
        collectionRef: collection,
        search,
        limit: limit ? Number(limit) : undefined,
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
