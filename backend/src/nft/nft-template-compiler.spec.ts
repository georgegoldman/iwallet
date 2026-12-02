import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertValidMoveModuleName,
  assertValidMoveStructName,
  checkSuiCliAvailability,
  compileNftTemplateContract,
  renderNftContractFromTemplate,
  toMoveHexStringExpr,
  validateCustomFields,
} from './nft-template-compiler.js';
import { NFT_TEMPLATE_KINDS } from './nft-template-registry.js';

test('Move identifier & custom field validators reject reserved keywords, collisions, and injection payloads', () => {
  assert.throws(() => assertValidMoveModuleName('module'), /INVALID_MOVE_IDENTIFIER/);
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
    () => validateCustomFields([{ name: 'bad field', type: 'string' }]),
    /INVALID_MOVE_IDENTIFIER/
  );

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

    assert.ok(compiled.modules.length >= (compiled.transferable ? 3 : 1), `${kind} should emit compiled bytecode modules`);
    assert.ok(compiled.dependencies.length >= 2, `${kind} should resolve MoveStdlib + Sui deps`);
    assert.ok(compiled.mainMoveSource.includes('display_registry::new_with_publisher'), `${kind} must use Sui 1.85 Display V2`);
    assert.equal(compiled.mainMoveSource.includes('sui::display::new_with_fields'), false, `${kind} must NEVER use deprecated Display V1`);

    if (kind === 'soulbound_badge') {
      assert.equal(compiled.transferable, false);
      assert.equal(compiled.royaltyRuleSource, null);
      assert.equal(compiled.kioskLockRuleSource, null);
      assert.ok(compiled.mainMoveSource.includes('has key {'));
    } else {
      assert.equal(compiled.transferable, true);
      assert.ok(compiled.royaltyRuleSource);
      assert.ok(compiled.kioskLockRuleSource);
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
