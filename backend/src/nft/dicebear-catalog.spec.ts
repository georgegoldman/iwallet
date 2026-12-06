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
  unwrapDiceBearReducedMotionSvg,
} from './dicebear-catalog.js';
import { NFT_TEMPLATE_KINDS } from './nft-template-registry.js';
import {
  NftArtworkStorageService,
  sanitizeSvgContent,
  validateRasterMagicBytes,
} from './nft-artwork-storage.service.js';
import {
  buildDiceBearExpressionFrameUrl,
  buildExpressionPresetsPayload,
  composeAnimatedExpressionSvg,
  EXPRESSION_ANIMATION_PRESETS,
  EXPRESSION_SUPPORTED_STYLES,
  getStyleExpressionTraitOptions,
  resolveExpressionFramesForStyle,
  supportsFaceExpressionAnimation,
} from './dicebear-expression-animator.js';
import { sanitizeSelectedNftArtwork } from '../agent/agent.service.js';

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
    assert.ok(animatedSvgUrl.includes('animationSpeed=3'));

    const sampleDiceBearSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><clipPath id="clip-test"><rect width="128" height="128" rx="0" ry="0"/></clipPath><style>@media (prefers-reduced-motion:no-preference){@keyframes blink{0%{opacity:1}50%{opacity:0}}.a{animation:1s linear infinite blink}}</style></defs><g clip-path="url(#clip-test)"><rect width="128" height="128" fill="#0f172a"/><g class="a"><path d="M10 10h20v20H10z"/></g></g></svg>';
    const unwrapped = unwrapDiceBearReducedMotionSvg(sampleDiceBearSvg);
    assert.ok(!unwrapped.includes('prefers-reduced-motion'));
    assert.ok(unwrapped.includes('@keyframes blink'));
    assert.ok(unwrapped.includes('iwNftFloat'));
    assert.ok(
      unwrapped.includes('<clipPath id="clip-test"><rect width="128" height="128" rx="0" ry="0"/></clipPath>'),
      'Must never inject <g> inside <defs><clipPath>'
    );
    // Verify strict XML element nesting balance
    const xmlStack: string[] = [];
    const tagScan = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)\b[^>]*>/g;
    let tok: RegExpExecArray | null;
    while ((tok = tagScan.exec(unwrapped)) !== null) {
      const rawTok = tok[0];
      const tagName = tok[1]!;
      if (rawTok.startsWith('</')) {
        assert.equal(xmlStack.pop(), tagName, `Mismatched closing tag </${tagName}> in unwrapped SVG`);
      } else if (!rawTok.endsWith('/>')) {
        xmlStack.push(tagName);
      }
    }
    assert.deepEqual(xmlStack, []);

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

  it('resolves valid DiceBear 11.x *Variant expression frames across all 29 static face styles and all 7 presets', () => {
    assert.equal(EXPRESSION_SUPPORTED_STYLES.length, 29);
    assert.equal(EXPRESSION_ANIMATION_PRESETS.length, 7);

    for (const style of EXPRESSION_SUPPORTED_STYLES) {
      assert.equal(supportsFaceExpressionAnimation(style), true, `Expected ${style} to support expressions`);
      const traits = getStyleExpressionTraitOptions(style);
      assert.ok(traits && traits.traits.length >= 1, `Expected trait dropdown options for ${style}`);

      for (const preset of EXPRESSION_ANIMATION_PRESETS) {
        const frames = resolveExpressionFramesForStyle({ style, preset: preset.id });
        assert.ok(frames.length >= 2, `Expected >=2 frames for ${style}/${preset.id}`);
        for (const f of frames) {
          assert.ok(
            Object.keys(f.params).length >= 1,
            `Expected >=1 DiceBear 11.x *Variant param for ${style}/${preset.id}`
          );
        }
      }
    }

    // Spot-check style-specific DiceBear 11.x parameter names
    const openPeepsUrl = buildDiceBearExpressionFrameUrl({
      style: 'open-peeps',
      seed: 'Hero1',
      frameParams: { expressionVariant: 'awe' },
      backgroundColor: '1b1035,0f172a',
      backgroundFill: 'linear',
    });
    assert.ok(openPeepsUrl.includes('expressionVariant=awe'));
    assert.ok(openPeepsUrl.includes('backgroundColor=1b1035&backgroundColor=0f172a'));

    const dylanUrl = buildDiceBearExpressionFrameUrl({
      style: 'dylan',
      seed: 'Hero1',
      frameParams: { moodVariant: 'superHappy' },
    });
    assert.ok(dylanUrl.includes('moodVariant=superHappy'));

    const payload = buildExpressionPresetsPayload('avataaars');
    assert.equal(payload.supported, true);
    assert.equal(payload.presets.length, 7);
    assert.equal(payload.motions.length, 4);
    assert.ok(payload.traitOptions && payload.traitOptions.traits.length === 3);
  });

  it('composes multi-frame animated expression SVGs with hoisted defs, namespaced IDs, stationary backdrop, and pixel-art safety', () => {
    const mkFrame = (eyePath: string, mouthPath: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 280"><defs><clipPath id="viewboxMask"><rect width="280" height="280" rx="0" ry="0"/></clipPath><linearGradient id="background-color-grad"><stop offset="0%" stop-color="#1b1035"/><stop offset="100%" stop-color="#0f172a"/></linearGradient></defs><g clip-path="url(#viewboxMask)"><rect fill="url(#background-color-grad)" width="280" height="280" x="0" y="0"/><g id="face"><path d="${eyePath}" fill="#000"/><path d="${mouthPath}" fill="#fff"/><use href="#face"/></g></g></svg>`;

    const composed = composeAnimatedExpressionSvg({
      frameSvgs: [
        mkFrame('M10 10h5v5H10z', 'M20 40h10v4H20z'),
        mkFrame('M10 12h5v1H10z', 'M20 40h12v8H20z'),
        mkFrame('M10 10h6v6H10z', 'M18 38h16v10H18z'),
      ],
      weights: [4, 2, 3],
      motion: 'bounce',
      cycleSec: 2.6,
      speed: 1.5,
    });

    // Hoisted defs and non-colliding prefixed IDs
    assert.ok(composed.includes('id="f0_viewboxMask"'));
    assert.ok(composed.includes('id="f1_viewboxMask"'));
    assert.ok(composed.includes('id="f2_viewboxMask"'));
    assert.ok(composed.includes('url(#f0_background-color-grad)'));
    assert.ok(composed.includes('href="#f1_face"'));
    assert.ok(composed.includes('cubic-bezier(0.4, 0, 0.2, 1) infinite'));
    assert.ok(composed.includes('.iw-f0 { opacity: 1; }'));
    assert.ok(composed.includes('@keyframes iw-f1'));
    assert.ok(composed.includes('@keyframes iw-f2'));
    assert.ok(composed.includes('@keyframes iw-bounce'));
    assert.ok(!/<script/i.test(composed));

    // Backdrop rect must sit outside <g class="iw-motion"> so canvas edges never wobble
    const backdropIdx = composed.indexOf('url(#f0_background-color-grad)" width="280"');
    const motionIdx = composed.indexOf('<g class="iw-motion">');
    assert.ok(backdropIdx > 0 && motionIdx > backdropIdx, 'Static backdrop rect should precede .iw-motion');

    // Still mode omits head motion keyframes
    const stillSvg = composeAnimatedExpressionSvg({
      frameSvgs: [mkFrame('M1 1h2v2H1z', 'M2 2h3v3H2z'), mkFrame('M1 2h2v1H1z', 'M2 3h4v4H2z')],
      motion: 'still',
    });
    assert.ok(!stillSvg.includes('@keyframes iw-groove'));
    assert.ok(!stillSvg.includes('@keyframes iw-nod'));
    assert.ok(!stillSvg.includes('@keyframes iw-bounce'));

    // Transparent pixel-art safety: small 1x1 pixel <rect fill="#ff0000"> must NEVER be yanked out into backdrop!
    const pixelFrame = (color: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><g><rect x="5" y="4" width="1" height="1" fill="${color}"/><rect x="10" y="4" width="1" height="1" fill="#000000"/></g></svg>`;
    const pixelSvg = composeAnimatedExpressionSvg({
      frameSvgs: [pixelFrame('#ff0000'), pixelFrame('#00ff00')],
      motion: 'groove',
    });
    const beforeMotion = pixelSvg.slice(0, pixelSvg.indexOf('<g class="iw-motion">'));
    assert.ok(!beforeMotion.includes('fill="#ff0000"'), 'Small pixel rect must remain inside animated frame');
  });

  it('sanitizes custom expression frames and preserves expression metadata in selectedNftArtwork', () => {
    // Rejects unknown/malicious query keys and keeps only whitelisted avataaars params
    const customFrames = resolveExpressionFramesForStyle({
      style: 'avataaars',
      customFrames: [
        { eyesVariant: 'default', mouthVariant: 'smile', evilParam: '<script>' },
        { eyesVariant: 'hearts', mouthVariant: 'twinkle', badKey: 'drop table' },
      ],
    });
    assert.equal(customFrames.length, 2);
    assert.deepEqual(customFrames[0]!.params, { eyesVariant: 'default', mouthVariant: 'smile' });
    assert.deepEqual(customFrames[1]!.params, { eyesVariant: 'hearts', mouthVariant: 'twinkle' });

    const sanitizedArt = sanitizeSelectedNftArtwork({
      mode: 'dicebear',
      dicebearStyle: 'avataaars',
      dicebearSeedPrefix: 'Hero',
      dicebearEditionSeeds: ['Hero-ed-4', 'Hero-ed-12'],
      dicebearFormat: 'svg',
      dicebearAnimated: false,
      expressionPreset: 'wink_smile',
      expressionMotion: 'nod',
      expressionSpeed: 1.4,
      expressionCustomFrames: [
        { eyesVariant: 'default', mouthVariant: 'smile' },
        { eyesVariant: 'wink', mouthVariant: 'twinkle', 'bad key!': 'x' },
      ],
    });
    assert.ok(sanitizedArt);
    assert.equal(sanitizedArt!.dicebearAnimated, true);
    assert.deepEqual(sanitizedArt!.dicebearEditionSeeds, ['Hero-ed-4', 'Hero-ed-12']);
    assert.equal(sanitizedArt!.expressionPreset, 'wink_smile');
    assert.equal(sanitizedArt!.expressionMotion, 'nod');
    assert.equal(sanitizedArt!.expressionSpeed, 1.4);
    assert.deepEqual(sanitizedArt!.expressionCustomFrames, [
      { eyesVariant: 'default', mouthVariant: 'smile' },
      { eyesVariant: 'wink', mouthVariant: 'twinkle' },
    ]);
  });
});
