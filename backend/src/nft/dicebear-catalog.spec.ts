import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  ANIMATED_DICEBEAR_STYLES,
  buildDiceBearEditionBatch,
  buildDiceBearUrl,
  buildNftArtStudioPayload,
  DICEBEAR_API_VERSION,
  DICEBEAR_CATEGORIES,
  DICEBEAR_PALETTES,
  DICEBEAR_STYLES,
  isValidDiceBearStyle,
  normalizeDiceBearStyle,
  recommendDiceBearStylesForTemplate,
} from './dicebear-catalog.js';
import { NFT_TEMPLATE_KINDS } from './nft-template-registry.js';
import {
  NftArtworkStorageService,
  sanitizeSvgContent,
  validateRasterMagicBytes,
} from './nft-artwork-storage.service.js';

describe('DiceBear v11.x NFT Art Studio Catalog (69 Styles · 22 Animated) & Storage Security', () => {
  it('exposes all 7 categories covering all 69 unique official DiceBear v11.x styles and 22 animated styles', () => {
    assert.equal(DICEBEAR_API_VERSION, '11.x');
    assert.equal(DICEBEAR_CATEGORIES.length, 7);
    assert.equal(DICEBEAR_STYLES.length, 69);
    assert.equal(ANIMATED_DICEBEAR_STYLES.length, 22);

    const slugSet = new Set(DICEBEAR_STYLES.map((s) => s.slug));
    assert.equal(slugSet.size, 69, 'Expected 69 distinct DiceBear 11.x style slugs');

    const catIds = new Set(DICEBEAR_CATEGORIES.map((c) => c.id));
    for (const style of DICEBEAR_STYLES) {
      assert.ok(catIds.has(style.categoryId), `Style ${style.slug} has unknown category ${style.categoryId}`);
      assert.equal(isValidDiceBearStyle(style.slug), true);
      assert.ok(style.creator.length > 0 && style.license.length > 0);
    }

    assert.equal(normalizeDiceBearStyle('Pixel Art'), 'pixel-art');
    assert.equal(normalizeDiceBearStyle('GAZE_3D'), 'gaze-3d');
    assert.equal(normalizeDiceBearStyle('Voxel Bot'), 'voxel-bot');
    assert.equal(normalizeDiceBearStyle('nonexistent-style'), null);
  });

  it('builds deterministic DiceBear v11.x SVG/PNG URLs with backgroundColorFill, animation=true, and unique editions', () => {
    const animatedSvgUrl = buildDiceBearUrl({
      style: 'gaze-3d',
      seed: 'Lagos Tech Fest VIP #1',
      paletteId: 'obsidian_violet',
      animated: true,
    });
    assert.ok(animatedSvgUrl.startsWith('https://api.dicebear.com/11.x/gaze-3d/svg?'));
    assert.ok(animatedSvgUrl.includes('seed=Lagos-Tech-Fest-VIP-%231'));
    assert.ok(!animatedSvgUrl.includes('%2C'), 'Multi-stop backgroundColor must use repeated params, never %2C');
    assert.ok(animatedSvgUrl.includes('backgroundColor=1b1035&backgroundColor=0f172a'));
    assert.ok(animatedSvgUrl.includes('backgroundColorFill=linear'));
    assert.ok(animatedSvgUrl.includes('animation=true'));

    const staticSvgUrl = buildDiceBearUrl({
      style: 'gaze-3d',
      seed: 'Lagos Tech Fest VIP #1',
      animated: false,
    });
    assert.ok(!staticSvgUrl.includes('animation=true'));

    const pngUrl = buildDiceBearUrl({
      style: 'voxel-bot',
      seed: 'AgentDroid',
      format: 'png',
      backgroundColor: 'transparent',
    });
    assert.ok(pngUrl.startsWith('https://api.dicebear.com/11.x/voxel-bot/png?'));
    assert.ok(!pngUrl.includes('backgroundColor='));
    assert.ok(!pngUrl.includes('animation=true'));

    const batch = buildDiceBearEditionBatch({
      style: 'planets',
      seedPrefix: 'CyberRonin',
      count: 5,
      startEdition: 1,
      paletteId: 'emerald_matrix',
    });
    assert.equal(batch.length, 5);
    assert.equal(new Set(batch).size, 5, 'Every minted edition must receive a distinct DiceBear seed URL');
    assert.ok(batch[0]!.includes('CyberRonin-ed-1'));
    assert.ok(batch[4]!.includes('CyberRonin-ed-5'));
  });

  it('curates valid Agent Picks and art studio payloads for all 6 Move 2024 contract templates', () => {
    for (const kind of NFT_TEMPLATE_KINDS) {
      const picks = recommendDiceBearStylesForTemplate(kind);
      assert.ok(picks.length >= 4, `Expected >=4 recommended styles for ${kind}`);
      for (const slug of picks) {
        assert.equal(isValidDiceBearStyle(slug), true);
      }

      const payload = buildNftArtStudioPayload({
        templateKind: kind,
        collectionName: `Test ${kind}`,
        quantity: 4,
      });
      assert.equal(payload.kind, 'nft_art_studio');
      assert.equal(payload.dicebearVersion, '11.x');
      assert.equal(payload.categories.length, 7);
      assert.equal(payload.totalStyles, 69);
      assert.equal(payload.animatedCount, 22);
      const totalStylesInPayload = payload.categories.reduce((acc, c) => acc + c.styles.length, 0);
      assert.equal(totalStylesInPayload, 69);
      assert.equal(payload.editionPreviewUrls.length, 4);
      assert.equal(payload.palettes.length, DICEBEAR_PALETTES.length);
    }
  });

  it('sanitizes active scripting payloads out of uploaded SVGs and validates raster magic headers', () => {
    const dirtySvg = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><a href="javascript:evil()"><circle cx="10" cy="10" r="8" onclick="pwn()"/></a></svg>`;
    const cleanBuf = sanitizeSvgContent(dirtySvg);
    const cleanText = cleanBuf.toString('utf8');
    assert.ok(cleanText.includes('<circle'));
    assert.ok(!/<script/i.test(cleanText));
    assert.ok(!/onload=/i.test(cleanText));
    assert.ok(!/onclick=/i.test(cleanText));
    assert.ok(!/javascript:/i.test(cleanText));

    assert.throws(() => sanitizeSvgContent('<html>not an svg</html>'));

    const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const fakePng = Buffer.from('not-a-real-png-header');
    assert.equal(validateRasterMagicBytes('image/png', validPng), true);
    assert.equal(validateRasterMagicBytes('image/png', fakePng), false);
  });

  it('hosts single & batch uploaded images cleanly via local dev fallback when Supabase storage is bypassed', async () => {
    const prevForce = process.env.NFT_ARTWORK_FORCE_LOCAL;
    process.env.NFT_ARTWORK_FORCE_LOCAL = '1';
    const svc = new NftArtworkStorageService();
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const safeSvg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#7c3aed"/></svg>',
      'utf8'
    );

    const createdKeys: string[] = [];
    try {
      const res = await svc.uploadBatch(
        {
          sub: 'test-art-user',
          kind: 'user',
          method: 'google',
          gmail: 'art@example.com',
          address: '0x1111111111111111111111111111111111111111111111111111111111111111',
        },
        [
          {
            filename: 'hero-1.png',
            mimeType: 'image/png',
            dataBase64: `data:image/png;base64,${validPng.toString('base64')}`,
          },
          {
            filename: 'badge-2.svg',
            mimeType: 'image/svg+xml',
            dataBase64: safeSvg.toString('base64'),
          },
        ],
        'http://localhost:3001'
      );

      assert.equal(res.storageProvider, 'local-fallback');
      assert.equal(res.assets.length, 2);
      assert.ok(res.assets[0]!.url.startsWith('http://localhost:3001/api/nft-studio/art/file/'));
      assert.ok(res.assets[1]!.url.endsWith('.svg'));

      for (const a of res.assets) {
        createdKeys.push(a.storageKey);
        const readBack = await svc.readLocalFallbackFile(a.storageKey);
        assert.ok(readBack, `Expected local fallback file ${a.storageKey} to be readable`);
        assert.equal(readBack!.mimeType, a.mimeType);
      }
      // Reject path traversal attempts
      assert.equal(await svc.readLocalFallbackFile('../package.json'), null);
    } finally {
      if (prevForce === undefined) delete process.env.NFT_ARTWORK_FORCE_LOCAL;
      else process.env.NFT_ARTWORK_FORCE_LOCAL = prevForce;
      const localDir = path.resolve(process.cwd(), '.local-nft-art');
      for (const key of createdKeys) {
        await fs.unlink(path.join(localDir, key)).catch(() => {});
      }
    }
  });
});
