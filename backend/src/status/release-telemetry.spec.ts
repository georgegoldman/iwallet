import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildBackendReleaseTelemetry,
  computeToolRegistryTelemetry,
  humanizeModulePath,
  isTrivialCommitSubject,
  synthesizeDynamicReleaseCopy,
} from './release-telemetry.js';

test('humanizeModulePath formats real source paths cleanly and skips tests/lockfiles', () => {
  assert.equal(
    humanizeModulePath('frontend/app/components/OnChainEChartsLineCard.tsx'),
    'OnChain ECharts Line Card'
  );
  assert.equal(
    humanizeModulePath('backend/src/market/sui-echarts-line.ts'),
    'Sui ECharts Line'
  );
  assert.equal(
    humanizeModulePath('backend/src/auth/auth.controller.ts'),
    'Auth Controller'
  );
  assert.equal(humanizeModulePath('backend/src/market/sui-echarts-line.spec.ts'), null);
  assert.equal(humanizeModulePath('frontend/pnpm-lock.yaml'), null);
});

test('computeToolRegistryTelemetry detects both new tools and schema/description updates on existing tools', () => {
  const v1 = computeToolRegistryTelemetry([
    {
      name: 'render_onchain_line_chart',
      description: 'Renders basic line charts.',
      inputSchema: { properties: { variant: { enum: ['area', 'basic'] } } },
    },
  ]);
  const v2 = computeToolRegistryTelemetry([
    {
      name: 'render_onchain_line_chart',
      description: 'Renders obsidian stipple_terrain and candlestick charts.',
      inputSchema: {
        properties: { variant: { enum: ['stipple_terrain', 'candlestick', 'area', 'basic'] } },
      },
    },
  ]);

  assert.notEqual(v1.toolSignature, v2.toolSignature);
  assert.notEqual(
    v1.toolDigests.render_onchain_line_chart?.hash,
    v2.toolDigests.render_onchain_line_chart?.hash
  );
  assert.ok(
    v2.toolDigests.render_onchain_line_chart?.summary.includes('stipple_terrain'),
    'Expected 1-line summary to reflect updated tool description'
  );
});

test('synthesizeDynamicReleaseCopy & buildBackendReleaseTelemetry produce live non-hardcoded metadata', () => {
  assert.equal(isTrivialCommitSubject('fix'), true);
  assert.equal(isTrivialCommitSubject('update'), true);
  assert.equal(
    isTrivialCommitSubject('feat(charts): add stippled terrain point-cloud HUD'),
    false
  );

  const dynamicCopy = synthesizeDynamicReleaseCopy({
    changedModules: ['OnChain ECharts Line Card', 'Sui ECharts Line', 'Auth Controller'],
    frontendChangedModules: ['OnChain ECharts Line Card'],
    backendChangedModules: ['Sui ECharts Line', 'Auth Controller'],
    meaningfulCommits: [{ sha: '1f2a15e', subject: 'migrated from prompt engineering to context engineering' }],
    toolCount: 44,
  });

  assert.equal(
    dynamicCopy.releaseTitle,
    'Updated OnChain ECharts Line Card, Sui ECharts Line, Auth Controller'
  );
  assert.equal(
    dynamicCopy.releaseTitle.includes('Sui DEX & NFT Market Terminal'),
    false,
    'Must never contain legacy hardcoded release title'
  );
  assert.ok(dynamicCopy.highlights.some((h) => h.includes('OnChain ECharts Line Card')));
  assert.ok(dynamicCopy.highlights.some((h) => h.includes('Sui ECharts Line')));

  const liveSnap = buildBackendReleaseTelemetry([
    { name: 'get_sui_price', description: 'Fetches live SUI price.' },
  ]);
  assert.match(liveSnap.version, /^\d+\.\d+\.\d+/);
  assert.equal(
    liveSnap.releaseTitle.includes('Sui DEX & NFT Market Terminal'),
    false
  );
  assert.ok(liveSnap.buildId.length >= 6);
});
