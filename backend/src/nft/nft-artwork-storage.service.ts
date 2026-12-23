import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { dbBackend } from '../cf-db.client.js';
import { sb } from '../supabase.js';
import type { AuthUser } from '../auth/user-context.js';
import { PORT } from '../config.js';

export const NFT_ARTWORK_BUCKET = (process.env.SUPABASE_NFT_ART_BUCKET || 'nft-artwork').trim();
export const MAX_UPLOAD_FILES_PER_BATCH = 20;
export const MAX_UPLOAD_BYTES_PER_FILE = 5 * 1024 * 1024; // 5 MB

const LOCAL_ART_DIR = path.resolve(process.cwd(), '.local-nft-art');

const ALLOWED_MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
};

export interface UploadArtworkFileInput {
  filename: string;
  mimeType: string;
  dataBase64: string;
}

export interface UploadedArtworkAsset {
  index: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  storageKey: string;
  storageProvider: 'cloudflare' | 'supabase' | 'local-fallback';
}

export function sanitizeSvgContent(rawSvg: string): Buffer {
  const trimmed = rawSvg.trim();
  if (!/<svg[\s>]/i.test(trimmed)) {
    throw new Error('Uploaded SVG does not contain a valid <svg> root element.');
  }
  const sanitized = trimmed
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/<embed[\s\S]*?\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:xlink:)?href\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '')
    .replace(/url\(\s*['"]?\s*javascript:[^)]*\)/gi, '');

  if (/\bjavascript:/i.test(sanitized) || /<script/i.test(sanitized)) {
    throw new Error('Uploaded SVG contained disallowed active scripting content.');
  }
  return Buffer.from(sanitized, 'utf8');
}

export function validateRasterMagicBytes(mimeType: string, buf: Buffer): boolean {
  if (buf.length < 8) return false;
  switch (mimeType) {
    case 'image/png':
      return (
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      );
    case 'image/jpeg':
    case 'image/jpg':
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case 'image/gif': {
      const sig = buf.subarray(0, 6).toString('ascii');
      return sig === 'GIF87a' || sig === 'GIF89a';
    }
    case 'image/webp':
      return (
        buf.length >= 12 &&
        buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buf.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    default:
      return false;
  }
}

function stripDataUrlPrefix(raw: string): { inlineMime?: string; base64: string } {
  const m = raw.trim().match(/^data:([^;]+);base64,([\s\S]+)$/i);
  if (m) {
    return { inlineMime: m[1]!.trim().toLowerCase(), base64: m[2]!.replace(/\s+/g, '') };
  }
  return { base64: raw.trim().replace(/\s+/g, '') };
}

function safeFilename(name: string, ext: string): string {
  const base = path
    .basename(name || `artwork.${ext}`)
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 64);
  return base || `artwork.${ext}`;
}

@Injectable()
export class NftArtworkStorageService {
  private bucketReadyPromise: Promise<boolean> | null = null;

  private async ensureSupabaseBucket(): Promise<boolean> {
    if (process.env.NFT_ARTWORK_FORCE_LOCAL === '1') return false;
    if (this.bucketReadyPromise) return this.bucketReadyPromise;

    this.bucketReadyPromise = (async () => {
      try {
        const existing = await sb.storage.getBucket(NFT_ARTWORK_BUCKET);
        if (!existing.error && existing.data) {
          if (!existing.data.public) {
            await sb.storage.updateBucket(NFT_ARTWORK_BUCKET, { public: true }).catch(() => {});
          }
          return true;
        }
        const created = await sb.storage.createBucket(NFT_ARTWORK_BUCKET, {
          public: true,
          fileSizeLimit: MAX_UPLOAD_BYTES_PER_FILE,
          allowedMimeTypes: Object.keys(ALLOWED_MIME_TO_EXT),
        });
        if (!created.error) return true;
        // Bucket might already exist under a race condition
        if (/already exists/i.test(created.error.message || '')) return true;
        return false;
      } catch {
        return false;
      }
    })();

    const ok = await this.bucketReadyPromise;
    if (!ok) {
      // Allow retrying later if storage comes back online
      this.bucketReadyPromise = null;
    }
    return ok;
  }

  private resolvePublicBackendBaseUrl(requestOrigin?: string): string {
    const envBase = (
      process.env.BACKEND_PUBLIC_URL ||
      process.env.PUBLIC_BACKEND_URL ||
      requestOrigin ||
      `http://localhost:${PORT}`
    )
      .trim()
      .replace(/\/$/, '');
    return envBase;
  }

  async uploadBatch(
    user: AuthUser,
    files: UploadArtworkFileInput[],
    requestOrigin?: string
  ): Promise<{
    storageProvider: 'cloudflare' | 'supabase' | 'local-fallback';
    assets: UploadedArtworkAsset[];
  }> {
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('Provide at least one image file to upload.');
    }
    if (files.length > MAX_UPLOAD_FILES_PER_BATCH) {
      throw new Error(`Maximum ${MAX_UPLOAD_FILES_PER_BATCH} images allowed per upload batch.`);
    }

    const ownerSeed = (user.address || user.agentId || user.gmail || 'anon').toLowerCase();
    const ownerHash = crypto.createHash('sha256').update(ownerSeed).digest('hex').slice(0, 16);
    const useRemote = await this.ensureSupabaseBucket();
    const remoteProvider: 'cloudflare' | 'supabase' =
      dbBackend() === 'cloudflare' ? 'cloudflare' : 'supabase';
    const assets: UploadedArtworkAsset[] = [];
    let resolvedProvider: 'cloudflare' | 'supabase' | 'local-fallback' = useRemote
      ? remoteProvider
      : 'local-fallback';

    for (let i = 0; i < files.length; i += 1) {
      const f = files[i]!;
      const { inlineMime, base64 } = stripDataUrlPrefix(String(f.dataBase64 || ''));
      const mimeType = (inlineMime || String(f.mimeType || '')).trim().toLowerCase();
      const canonicalMime = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType;
      const ext = ALLOWED_MIME_TO_EXT[canonicalMime];
      if (!ext) {
        throw new Error(
          `Unsupported image type "${mimeType || 'unknown'}" for "${f.filename || `file-${i + 1}`}". Allowed: PNG, JPG, WEBP, GIF, SVG.`
        );
      }

      let buf: Buffer = Buffer.from(base64, 'base64');
      if (buf.length === 0) {
        throw new Error(`File "${f.filename || `file-${i + 1}`}" is empty.`);
      }
      if (buf.length > MAX_UPLOAD_BYTES_PER_FILE) {
        throw new Error(
          `File "${f.filename || `file-${i + 1}`}" exceeds the ${Math.round(
            MAX_UPLOAD_BYTES_PER_FILE / (1024 * 1024)
          )} MB limit.`
        );
      }

      if (canonicalMime === 'image/svg+xml') {
        buf = sanitizeSvgContent(buf.toString('utf8'));
      } else if (!validateRasterMagicBytes(canonicalMime, buf)) {
        throw new Error(
          `File "${f.filename || `file-${i + 1}`}" does not match valid ${ext.toUpperCase()} image headers.`
        );
      }

      const uniqueId = `${Date.now()}-${crypto.randomUUID().slice(0, 10)}`;
      const flatKey = `${ownerHash}_${uniqueId}.${ext}`;
      const supabasePath = `${ownerHash}/${uniqueId}.${ext}`;
      const cleanName = safeFilename(f.filename, ext);

      let uploadedUrl = '';
      let itemProvider: 'cloudflare' | 'supabase' | 'local-fallback' = 'local-fallback';

      if (useRemote) {
        try {
          const res = await sb.storage.from(NFT_ARTWORK_BUCKET).upload(supabasePath, buf, {
            contentType: canonicalMime,
            cacheControl: '31536000',
            upsert: false,
          });
          if (!res.error) {
            const pub = sb.storage.from(NFT_ARTWORK_BUCKET).getPublicUrl(supabasePath);
            if (pub.data?.publicUrl) {
              uploadedUrl = pub.data.publicUrl;
              itemProvider = remoteProvider;
            }
          }
        } catch {
          // Fall back cleanly to local disk storage in dev
        }
      }

      if (!uploadedUrl) {
        await fs.mkdir(LOCAL_ART_DIR, { recursive: true });
        await fs.writeFile(path.join(LOCAL_ART_DIR, flatKey), buf);
        const baseUrl = this.resolvePublicBackendBaseUrl(requestOrigin);
        uploadedUrl = `${baseUrl}/api/nft-studio/art/file/${encodeURIComponent(flatKey)}`;
        itemProvider = 'local-fallback';
        resolvedProvider = 'local-fallback';
      }

      assets.push({
        index: i,
        filename: cleanName,
        mimeType: canonicalMime,
        sizeBytes: buf.length,
        url: uploadedUrl,
        storageKey: itemProvider === 'supabase' ? supabasePath : flatKey,
        storageProvider: itemProvider,
      });
    }

    return {
      storageProvider: resolvedProvider,
      assets,
    };
  }

  async readLocalFallbackFile(key: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const cleanKey = path.basename(String(key || '').trim());
    if (!/^[a-f0-9]{16}_\d+-[a-f0-9-]{8,16}\.(png|jpg|webp|gif|svg)$/i.test(cleanKey)) {
      return null;
    }
    const fullPath = path.join(LOCAL_ART_DIR, cleanKey);
    try {
      const buffer = await fs.readFile(fullPath);
      const ext = path.extname(cleanKey).slice(1).toLowerCase();
      const mimeMap: Record<string, string> = {
        png: 'image/png',
        jpg: 'image/jpeg',
        webp: 'image/webp',
        gif: 'image/gif',
        svg: 'image/svg+xml',
      };
      return {
        buffer,
        mimeType: mimeMap[ext] || 'application/octet-stream',
      };
    } catch {
      return null;
    }
  }
}

export const nftArtworkStorageSingleton = new NftArtworkStorageService();
