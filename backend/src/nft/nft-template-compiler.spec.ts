import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assertValidMoveModuleName,
  assertValidMoveStructName,
  checkSuiCliAvailability,
  compileNftTemplateContract,
  DEFAULT_NFT_WEBSITE_URL,
  ensureOfflineSuiConfigDir,
  normalizePublicProjectUrl,
  renderNftContractFromTemplate,
  resolveDefaultNftProjectUrl,
  toMoveHexStringExpr,
  validateCustomFields,
} from './nft-template-compiler.js';
import { NFT_TEMPLATE_KINDS } from './nft-template-registry.js';

test('Move identifier & custom field validators reject reserved keywords, collisions, and injection payloads', () => {
  assert.throws(() => assertValidMoveModuleName('module'), /INVALID_MOVE_IDENTIFIER/);
  assert.throws(() => assertValidMoveModuleName('accessory'), /INVALID_MOVE_IDENTIFIER/);
  assert.throws(() => assertValidMoveModuleName('royalty_rule'), /INVALID_MOVE_IDENTIFIER/);
  assert.throws(() => assertValidMoveModuleName('bad; abort 0;'), /INVALID_MOVE_IDENTIFIER/);
  assert.throws(() => assertValidMoveStructName('bad_lowercase', 'BAD'), /INVALID_MOVE_IDENTIFIER/);
  assert.throws(() => assertValidMoveStructName('NftCollection', 'NFT'), /INVALID_MOVE_IDENTIFIER/);
  assert.throws(() => assertValidMoveStructName('TICKET', 'TICKET'), /INVALID_MOVE_IDENTIFIER/);

  assert.throws(
    () => validateCustomFields([{ name: 'edition', type: 'u64' }]),
    /INVALID_MOVE_IDENTIFIER/
  );
  assert.throws(
    () => validateCustomFields([{ name: 'website', type: 'string' }]),
    /INVALID_MOVE_IDENTIFIER/
  );
  assert.throws(
    () => validateCustomFields([{ name: 'bad field', type: 'string' }]),
    /INVALID_MOVE_IDENTIFIER/
  );

  // Default NFT website resolves cleanly to https://iwalletfi.vercel.app/, while bare org/DAO domains normalize to HTTPS
  assert.equal(resolveDefaultNftProjectUrl(), DEFAULT_NFT_WEBSITE_URL);
  assert.equal(resolveDefaultNftProjectUrl('https://iwallet.sui'), 'https://iwalletfi.vercel.app/');
  assert.equal(resolveDefaultNftProjectUrl('http://localhost:3000'), 'https://iwalletfi.vercel.app/');
  assert.equal(resolveDefaultNftProjectUrl('javascript:alert(1)'), 'https://iwalletfi.vercel.app/');
  assert.equal(resolveDefaultNftProjectUrl('https://example.com/drop'), 'https://example.com/drop');
  assert.equal(resolveDefaultNftProjectUrl('acme.xyz'), 'https://acme.xyz/');
  assert.equal(normalizePublicProjectUrl('mydao.org/pass'), 'https://mydao.org/pass');
  assert.equal(normalizePublicProjectUrl('localhost:3000'), null);

  // Hex byte literal neutralizes quotes, backslashes, newlines, and Move code injection
  const hostile = '"; abort 0; // \n public fun pwn() {}';
  const hexExpr = toMoveHexStringExpr(hostile);
  assert.ok(hexExpr.startsWith('string::utf8(x"'));
  assert.equal(hexExpr.includes('abort'), false);
  assert.equal(hexExpr.includes('\n'), false);
});

test('Real Sui CLI compiles ALL 6 Move 2024 NFT archetypes + custom typed schema & injection payload cleanly', async (t) => {
  const cli = await checkSuiCliAvailability();
  if (!cli.available) {
    t.skip('sui CLI not installed in this environment');
    return;
  }

  for (const kind of NFT_TEMPLATE_KINDS) {
    const compiled = await compileNftTemplateContract({
      name: `Test ${kind} 2026`,
      symbol: `T${kind.slice(0, 4).toUpperCase()}`,
      templateKind: kind,
      ...(kind === 'event_ticket'
        ? {
            templateConfig: {
              event_name: 'Lagos "Web3" Summit; // inject?',
              venue: 'Landmark Centre\nHall B',
              event_date_ms: 1_800_000_000_000,
              seat_section: 'VIP',
            },
          }
        : {}),
      ...(kind === 'custom'
        ? {
            moduleName: 'rwa_gold_bar',
            structName: 'GoldReceipt',
            customFields: [
              { name: 'vault_serial', type: 'string', defaultValue: 'ZRH-001', mutable: false },
              { name: 'weight_grams', type: 'u64', defaultValue: 100, mutable: true },
              { name: 'audited', type: 'bool', defaultValue: true, mutable: true },
              { name: 'custodian', type: 'address', defaultValue: '0x1', mutable: true },
            ],
            customEvents: ['BAR_AUDITED', 'BAR_REDEEMED'],
          }
        : {}),
    });

    assert.ok(compiled.modules.length >= (compiled.transferable ? 3 : 2), `${kind} should emit compiled bytecode modules`);
    assert.ok(compiled.dependencies.length >= 2, `${kind} should resolve MoveStdlib + Sui deps`);
    assert.ok(compiled.mainMoveSource.includes('display_registry::new_with_publisher'), `${kind} must use Sui 1.85 Display V2`);
    assert.equal(compiled.mainMoveSource.includes('sui::display::new_with_fields'), false, `${kind} must NEVER use deprecated Display V1`);
    assert.equal(compiled.launchModuleSource, null, `${kind} must NEVER emit a duplicate iw_launch Publisher module`);
    assert.equal(compiled.kioskLockRuleSource, null, `${kind} v2.5 must NEVER emit a custom kiosk_lock_rule module (uses Mysten canonical @mysten/kiosk)`);
    assert.ok(compiled.accessoryModuleSource.includes('public struct NftAccessory has key, store'), `${kind} must isolate NftAccessory into accessory module`);
    assert.equal(compiled.mainMoveSource.includes('public struct NftAccessory '), false, `${kind} main NFT module must not declare sibling NftAccessory key+store struct`);
    assert.ok(compiled.mainMoveSource.includes('public struct NftCollection has key {'), `${kind} NftCollection must be key-only (no store)`);
    assert.equal(compiled.manifest.schemaVersion, '2.7');
    assert.ok(compiled.mainMoveSource.includes('public fun create_collection_with_genesis('), `${kind} v2.7 must emit atomic PTB create_collection_with_genesis helper`);
    assert.ok(compiled.mainMoveSource.includes('public fun deposit_collection_proceeds('), `${kind} v2.7 must emit deposit_collection_proceeds helper for paid policy-gated mints`);
    assert.ok(compiled.mainMoveSource.includes('mint_paused: bool,'), `${kind} v2.7 create_collection* must accept explicit initial mint_paused flag`);
    assert.ok(compiled.manifest.displayV2Fields.includes('image_url'), `${kind} Display V2 must register standard image_url key`);
    assert.equal(compiled.manifest.displayV2Fields.includes('url'), false, `${kind} Display V2 must NOT use non-standard url key`);
    assert.ok(compiled.mainMoveSource.includes('public struct Attribute has copy, drop, store'));
    assert.ok(compiled.mainMoveSource.includes('url: Url'));
    assert.ok(compiled.mainMoveSource.includes('website: Url'));
    assert.ok(compiled.mainMoveSource.includes('url: vector<u8>'));
    assert.ok(compiled.mainMoveSource.includes('website: vector<u8>'));
    assert.ok(compiled.mainMoveSource.includes('url: url::new_unsafe_from_bytes(url)'));
    assert.ok(compiled.mainMoveSource.includes('website: url::new_unsafe_from_bytes(website)'));
    assert.ok(compiled.mainMoveSource.includes('public fun url(nft: &'));
    assert.ok(compiled.mainMoveSource.includes('public fun website(nft: &'));
    assert.ok(compiled.mainMoveSource.includes('public fun collection_url(collection: &NftCollection): &String'));
    assert.equal(compiled.mainMoveSource.includes('banner_url'), false, `${kind} v2.5 NftCollection must omit banner_url`);
    assert.ok(compiled.mainMoveSource.includes('media_type: String'));
    assert.ok(compiled.mainMoveSource.includes('animated: bool'));
    assert.ok(compiled.mainMoveSource.includes('animation_url: String'));

    if (kind === 'soulbound_badge') {
      assert.equal(compiled.transferable, false);
      assert.equal(compiled.royaltyRuleSource, null);
      assert.equal(compiled.kioskLockRuleSource, null);
      assert.equal(compiled.manifest.supportsMoveNativeMint, false);
      assert.ok(compiled.mainMoveSource.includes('has key {'));
      assert.ok(compiled.mainMoveSource.includes('public fun mint_soulbound_to'));
      assert.ok(compiled.mainMoveSource.includes('public fun mint_public_soulbound'));
    } else {
      assert.equal(compiled.transferable, true);
      assert.equal(compiled.manifest.supportsMoveNativeMint, true);
      assert.ok(compiled.mainMoveSource.includes('public fun mint_to_kiosk'));
      assert.ok(compiled.mainMoveSource.includes('public fun mint_to_address'));
      assert.ok(compiled.mainMoveSource.includes('public fun mint_public_to_kiosk'));
      assert.ok(compiled.mainMoveSource.includes('public fun mint_public_to_address'));
      assert.ok(compiled.royaltyRuleSource);
      assert.equal(compiled.kioskLockRuleSource, null);
    }
  }

  // Verify cache hit on identical template request
  const second = await compileNftTemplateContract({
    name: 'Test collectible_pfp 2026',
    symbol: 'TCOLL',
    templateKind: 'collectible_pfp',
  });
  assert.equal(second.cacheHit, true);

  // Verify parallel isolated builds do not race
  const [p1, p2, p3] = await Promise.all([
    compileNftTemplateContract({ name: 'Alpha Ticket', symbol: 'ALPH', templateKind: 'event_ticket' }),
    compileNftTemplateContract({ name: 'Beta Pass', symbol: 'BETA', templateKind: 'membership_pass' }),
    compileNftTemplateContract({ name: 'Gamma Sword', symbol: 'GAMM', templateKind: 'gaming_asset' }),
  ]);
  assert.notEqual(p1.sourceSha256, p2.sourceSha256);
  assert.notEqual(p2.sourceSha256, p3.sourceSha256);
  assert.ok(p1.modules.length >= 3 && p2.modules.length >= 3 && p3.modules.length >= 3);

  // Pure render check for custom non-transferable schema
  const rendered = renderNftContractFromTemplate({
    name: 'Custom Soulbound',
    templateKind: 'custom',
    transferable: false,
    customFields: [{ name: 'score', type: 'u64', defaultValue: 99 }],
  });
  assert.equal(rendered.transferable, false);
  assert.equal(rendered.manifest.customFields.length, 1);
});

test('Offline Sui Move build succeeds with NO ~/.sui/sui_config/client.yaml (exact Railway Docker environment)', async (t) => {
  const cli = await checkSuiCliAvailability();
  if (!cli.available) {
    t.skip('sui CLI not installed in this environment');
    return;
  }

  const prevHome = process.env.HOME;
  const prevMoveHome = process.env.MOVE_HOME;
  const prevSuiConfigDir = process.env.SUI_CONFIG_DIR;
  const emptyHome = await fs.mkdtemp(path.join(os.tmpdir(), 'iwallet-empty-home-'));
  const realMoveHome = prevMoveHome || path.join(os.homedir(), '.move');

  try {
    const cfgDir = await ensureOfflineSuiConfigDir('testnet');
    const clientYaml = await fs.readFile(path.join(cfgDir, 'client.yaml'), 'utf8');
    assert.ok(clientYaml.includes('active_env: testnet'));

    process.env.HOME = emptyHome;
    process.env.MOVE_HOME = realMoveHome;
    delete process.env.SUI_CONFIG_DIR;

    const compiled = await compileNftTemplateContract({
      name: 'Docker Offline Proof',
      symbol: 'DOPF',
      templateKind: 'collectible_pfp',
    });

    assert.ok(compiled.modules.length >= 3, 'Should emit compiled bytecode modules without ~/.sui');
    assert.ok(compiled.dependencies.length >= 2, 'Should resolve MoveStdlib + Sui deps offline');
    assert.ok(compiled.compileDurationMs < 20_000, 'Offline compile must never hang on stdin prompt');
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevMoveHome === undefined) delete process.env.MOVE_HOME;
    else process.env.MOVE_HOME = prevMoveHome;
    if (prevSuiConfigDir === undefined) delete process.env.SUI_CONFIG_DIR;
    else process.env.SUI_CONFIG_DIR = prevSuiConfigDir;
    await fs.rm(emptyHome, { recursive: true, force: true }).catch(() => {});
  }
});
