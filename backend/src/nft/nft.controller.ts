import dns from 'node:dns';
import https from 'node:https';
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
  buildDiceBearUrl,
  buildNftArtStudioPayload,
  normalizeDiceBearStyle,
  type DiceBearBackgroundFill,
  type DiceBearCategoryId,
  type DiceBearFormat,
} from './dicebear-catalog.js';
import type { NftTemplateKind } from './nft-template-registry.js';

interface CachedDiceBearAsset {
  buffer: Buffer;
  contentType: string;
  cachedAt: number;
}

const DICEBEAR_HOST = 'api.dicebear.com';
const DICEBEAR_IPV4_TTL_MS = 30 * 60 * 1000;
const DICEBEAR_ASSET_TTL_MS = 60 * 60 * 1000;
const DICEBEAR_LRU_MAX = 400;

let cachedDiceBearIpv4: { ip: string; expiresAt: number } | null = null;
const dicebearAssetCache = new Map<string, CachedDiceBearAsset>();
const dicebearInflight = new Map<string, Promise<CachedDiceBearAsset>>();
const dicebearIpv4Agent = new https.Agent({ keepAlive: true, maxSockets: 24 });

async function resolveDiceBearIpv4(): Promise<string> {
  const now = Date.now();
  if (cachedDiceBearIpv4 && cachedDiceBearIpv4.expiresAt > now) {
    return cachedDiceBearIpv4.ip;
  }
  let ips: string[] = [];
  try {
    const fastResolver = new dns.promises.Resolver({ timeout: 2000, tries: 2 });
    fastResolver.setServers(['1.1.1.1', '8.8.8.8']);
    ips = await fastResolver.resolve4(DICEBEAR_HOST);
  } catch {
    ips = await dns.promises.resolve4(DICEBEAR_HOST);
  }
  const ip = ips[0];
  if (!ip) {
    throw new Error('Unable to resolve IPv4 address for api.dicebear.com');
  }
  cachedDiceBearIpv4 = { ip, expiresAt: now + DICEBEAR_IPV4_TTL_MS };
  return ip;
}

async function fetchDiceBearOverIpv4(upstreamUrl: string): Promise<CachedDiceBearAsset> {
  const cached = dicebearAssetCache.get(upstreamUrl);
  if (cached && Date.now() - cached.cachedAt < DICEBEAR_ASSET_TTL_MS) {
    dicebearAssetCache.delete(upstreamUrl);
    dicebearAssetCache.set(upstreamUrl, cached);
    return cached;
  }
  const existing = dicebearInflight.get(upstreamUrl);
  if (existing) return existing;

  const task = (async (): Promise<CachedDiceBearAsset> => {
    const ipv4 = await resolveDiceBearIpv4();
    const lookup: any = (_hostname: string, opts: any, cb: any) => {
      const callback = typeof opts === 'function' ? opts : cb;
      if (opts && typeof opts === 'object' && opts.all) {
        callback(null, [{ address: ipv4, family: 4 }]);
        return;
      }
      callback(null, ipv4, 4);
    };

    const asset = await new Promise<CachedDiceBearAsset>((resolve, reject) => {
      const parsed = new URL(upstreamUrl);
      const req = https.get(
        upstreamUrl,
        {
          headers: {
            Accept: 'image/svg+xml,image/png,*/*',
            'User-Agent': 'iWallet-NFT-Studio/1.0',
          },
          agent: dicebearIpv4Agent,
          lookup,
          timeout: 8000,
        },
        (upstreamRes) => {
          const status = upstreamRes.statusCode || 502;
          const chunks: Buffer[] = [];
          upstreamRes.on('data', (c: Buffer) => chunks.push(c));
          upstreamRes.on('end', () => {
            if (status < 200 || status >= 300) {
              reject(new Error(`DiceBear upstream HTTP ${status}`));
              return;
            }
            resolve({
              buffer: Buffer.concat(chunks),
              contentType:
                String(upstreamRes.headers['content-type'] || '').trim() ||
                (parsed.pathname.endsWith('/png') ? 'image/png' : 'image/svg+xml'),
              cachedAt: Date.now(),
            });
          });
        }
      );
      req.on('timeout', () => {
        req.destroy(new Error('DiceBear IPv4 upstream timeout'));
      });
      req.on('error', reject);
    });

    dicebearAssetCache.set(upstreamUrl, asset);
    while (dicebearAssetCache.size > DICEBEAR_LRU_MAX) {
      const oldest = dicebearAssetCache.keys().next().value;
      if (!oldest) break;
      dicebearAssetCache.delete(oldest);
    }
    return asset;
  })();

  dicebearInflight.set(upstreamUrl, task);
  try {
    return await task;
  } finally {
    dicebearInflight.delete(upstreamUrl);
  }
}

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
  @Get('art/dicebear/:style/:format')
  async proxyDiceBearPreview(
    @Param('style') rawStyle: string,
    @Param('format') rawFormat: string,
    @Query('seed') seed?: string,
    @Query('backgroundColor') backgroundColor?: string | string[],
    @Query('backgroundColorFill') backgroundColorFill?: string,
    @Query('animation') animation?: string,
    @Res() res?: Response
  ) {
    const cleanStyle = normalizeDiceBearStyle(rawStyle) || 'voxel-art';
    const format: DiceBearFormat = rawFormat === 'png' ? 'png' : 'svg';
    const normalizedBg = Array.isArray(backgroundColor)
      ? backgroundColor.join(',')
      : backgroundColor || undefined;
    const upstreamUrl = buildDiceBearUrl({
      style: cleanStyle,
      seed: seed || 'iwallet-nft',
      format,
      animated: animation !== 'false',
      backgroundColor: normalizedBg,
      backgroundFill:
        backgroundColorFill === 'radial'
          ? ('radial' as DiceBearBackgroundFill)
          : backgroundColorFill === 'linear'
            ? ('linear' as DiceBearBackgroundFill)
            : ('solid' as DiceBearBackgroundFill),
    });

    try {
      const asset = await fetchDiceBearOverIpv4(upstreamUrl);
      res!.setHeader('Content-Type', asset.contentType);
      res!.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
      res!.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      if (asset.contentType.includes('svg')) {
        res!.setHeader(
          'Content-Security-Policy',
          "default-src 'none'; style-src 'unsafe-inline'; img-src data:"
        );
      }
      res!.status(200).send(asset.buffer);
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
