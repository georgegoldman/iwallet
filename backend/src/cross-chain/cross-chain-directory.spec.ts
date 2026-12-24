import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair as SolanaKeypair } from '@solana/web3.js';
import { Keypair as StellarKeypair } from '@stellar/stellar-sdk';
import {
  clearInMemoryCrossChainBindingsForTest,
  resolveCrossChainRecipient,
  type CrossChainBindingRow,
} from './cross-chain-directory.js';
import {
  classifyTurnDomains,
  selectSolanaSubIntentTools,
  selectStellarSubIntentTools,
} from '../agent/context-engine.js';
import { deriveStellarVaultContractId } from '../stellar/stellar-vault.service.js';
import { MCP_TOOLS } from '../mcp/tools/index.js';

const DAVID_SUI_VAULT =
  '0x7d91c743ceda07031ef9598c2f957b7e6207a4fabba2d2f708c1b97d7aa6e0d4';
const STELLAR_MAINNET_FACTORY =
  'CAGLU6HPLJCRIZN2NGBSDXZUJO4PCV24G52M7BSSY7PF7LCY6DGLHBQE';
const DAVID_STELLAR_OWNER = StellarKeypair.random().publicKey();
const DAVID_STELLAR_MAINNET_VAULT = deriveStellarVaultContractId(
  STELLAR_MAINNET_FACTORY,
  DAVID_STELLAR_OWNER,
  'Public Global Stellar Network ; September 2015'
);
const DAVID_SOLANA_OWNER = SolanaKeypair.generate().publicKey.toBase58();
const DAVID_SOLANA_MAINNET_TREASURY = SolanaKeypair.generate().publicKey.toBase58();
const DAVID_SOLANA_DEVNET_TREASURY = SolanaKeypair.generate().publicKey.toBase58();

const MOCK_PLATFORM_ENTRIES = [
  {
    name: 'david.iwallet.sui',
    label: 'david',
    address: DAVID_SUI_VAULT,
    aliases: ['david'],
    source: 'test',
    onChainVerified: true,
    isIWalletVault: true,
  },
  {
    name: 'goldman.iwallet.sui',
    label: 'goldman',
    address: '0x04865bfcef9b90ac991666603378be95715c7748c8d277c9c7c44b87ad8f0c9a',
    aliases: ['goldman'],
    source: 'test',
    onChainVerified: true,
    isIWalletVault: true,
  },
];

const mockResolveSuiNs = async (name: string) => {
  const clean = name.trim().toLowerCase();
  const hit = MOCK_PLATFORM_ENTRIES.find((e) => e.name === clean);
  if (!hit) return { found: false, name: clean, targetAddress: null, isIWalletVault: false };
  return {
    found: true,
    name: hit.name,
    targetAddress: hit.address,
    isIWalletVault: true,
  };
};

test('Unified @username (<handle>.iwallet.sui) resolves to chain-specific Sui, Stellar, and Solana vaults', async () => {
  clearInMemoryCrossChainBindingsForTest();

  const bindings: CrossChainBindingRow[] = [
    {
      id: 'stellar:mainnet:gmail:david@example.com',
      chain: 'stellar',
      network: 'mainnet',
      principal_key: 'gmail:david@example.com',
      gmail_email: 'david@example.com',
      sui_address: '0x1111111111111111111111111111111111111111111111111111111111111111',
      sui_vault_id: DAVID_SUI_VAULT,
      suins_name: 'david.iwallet.sui',
      handle: 'david',
      owner_address: DAVID_STELLAR_OWNER,
      vault_address: DAVID_STELLAR_MAINNET_VAULT,
      vault_pda: null,
    },
    {
      id: 'solana:mainnet-beta:gmail:david@example.com',
      chain: 'solana',
      network: 'mainnet-beta',
      principal_key: 'gmail:david@example.com',
      gmail_email: 'david@example.com',
      sui_address: '0x1111111111111111111111111111111111111111111111111111111111111111',
      sui_vault_id: DAVID_SUI_VAULT,
      suins_name: 'david.iwallet.sui',
      handle: 'david',
      owner_address: DAVID_SOLANA_OWNER,
      vault_address: DAVID_SOLANA_MAINNET_TREASURY,
      vault_pda: SolanaKeypair.generate().publicKey.toBase58(),
    },
    {
      id: 'solana:devnet:gmail:david@example.com',
      chain: 'solana',
      network: 'devnet',
      principal_key: 'gmail:david@example.com',
      gmail_email: 'david@example.com',
      sui_address: '0x1111111111111111111111111111111111111111111111111111111111111111',
      sui_vault_id: DAVID_SUI_VAULT,
      suins_name: 'david.iwallet.sui',
      handle: 'david',
      owner_address: DAVID_SOLANA_OWNER,
      vault_address: DAVID_SOLANA_DEVNET_TREASURY,
      vault_pda: SolanaKeypair.generate().publicKey.toBase58(),
    },
  ];

  const baseDeps = {
    resolveSuiNsFn: mockResolveSuiNs,
    entriesOverride: MOCK_PLATFORM_ENTRIES,
    lookupIdentityMetaFn: async ({ domain, label, suiVaultId }: any) => ({
      gmailEmail: label === 'david' ? 'david@example.com' : null,
      suiAddress: null,
      suiVaultId,
      suinsName: domain,
      handle: label,
    }),
    findBindingFn: async ({ chain, network, handle }: any) =>
      bindings.find((b) => b.chain === chain && b.network === network && b.handle === handle) ||
      null,
  };

  // 1. Sui resolution -> Sui 0x... Vault
  const suiRes = await resolveCrossChainRecipient({
    rawRecipient: '@david',
    chain: 'sui',
    network: 'mainnet',
    deps: baseDeps,
  });
  assert.equal(suiRes.status, 'resolved');
  assert.equal(suiRes.targetAddress, DAVID_SUI_VAULT);
  assert.equal(suiRes.handle, '@david');
  assert.equal(suiRes.domain, 'david.iwallet.sui');

  // 2. Stellar Mainnet resolution -> Stellar C... Soroban Vault (both @david and david.iwallet.sui)
  for (const input of ['@david', 'david.iwallet.sui', 'david']) {
    const xlmRes = await resolveCrossChainRecipient({
      rawRecipient: input,
      chain: 'stellar',
      network: 'mainnet',
      deps: baseDeps,
    });
    assert.equal(xlmRes.status, 'resolved');
    assert.equal(xlmRes.targetAddress, DAVID_STELLAR_MAINNET_VAULT);
    assert.equal(xlmRes.handle, '@david');
    assert.equal(xlmRes.domain, 'david.iwallet.sui');
  }

  // 3. Strict network isolation: Stellar testnet must NOT return Mainnet vault
  const xlmTestnet = await resolveCrossChainRecipient({
    rawRecipient: '@david',
    chain: 'stellar',
    network: 'testnet',
    deps: baseDeps,
  });
  assert.equal(xlmTestnet.status, 'chain_vault_not_activated');

  // 4. Solana Mainnet vs Devnet strict isolation -> respective Treasury PDA
  const solMainnet = await resolveCrossChainRecipient({
    rawRecipient: '@david',
    chain: 'solana',
    network: 'mainnet-beta',
    deps: baseDeps,
  });
  assert.equal(solMainnet.status, 'resolved');
  assert.equal(solMainnet.targetAddress, DAVID_SOLANA_MAINNET_TREASURY);

  const solDevnet = await resolveCrossChainRecipient({
    rawRecipient: 'david.iwallet.sui',
    chain: 'solana',
    network: 'devnet',
    deps: baseDeps,
  });
  assert.equal(solDevnet.status, 'resolved');
  assert.equal(solDevnet.targetAddress, DAVID_SOLANA_DEVNET_TREASURY);

  // 5. Contact alias ("my brother" -> "@david") works across Stellar & Solana too
  const aliasXlm = await resolveCrossChainRecipient({
    rawRecipient: 'my brother',
    chain: 'stellar',
    network: 'mainnet',
    deps: {
      ...baseDeps,
      lookupContactAliasFn: async (q) => (q.toLowerCase() === 'my brother' ? '@david' : null),
    },
  });
  assert.equal(aliasXlm.status, 'resolved');
  assert.equal(aliasXlm.targetAddress, DAVID_STELLAR_MAINNET_VAULT);
  assert.equal(aliasXlm.matchedAlias, 'my brother');
});

test('Cross-chain resolver blocks typos (fuzzy_onchain) and wrong-chain raw addresses', async () => {
  const deps = {
    resolveSuiNsFn: mockResolveSuiNs,
    entriesOverride: MOCK_PLATFORM_ENTRIES,
  };

  // Typo "@davd" suggests "@david" instead of failing silently or misrouting
  const typoRes = await resolveCrossChainRecipient({
    rawRecipient: '@davd',
    chain: 'stellar',
    network: 'mainnet',
    deps,
  });
  assert.equal(typoRes.status, 'fuzzy_onchain');
  assert.equal(typoRes.suggestions[0]?.label, 'david');

  // Passing a 0x Sui address to Stellar or Solana is cleanly rejected
  const suiToStellar = await resolveCrossChainRecipient({
    rawRecipient: DAVID_SUI_VAULT,
    chain: 'stellar',
    network: 'mainnet',
    deps,
  });
  assert.equal(suiToStellar.status, 'invalid');
  assert.match(suiToStellar.message, /0x Sui address/i);

  const suiToSolana = await resolveCrossChainRecipient({
    rawRecipient: DAVID_SUI_VAULT,
    chain: 'solana',
    network: 'mainnet-beta',
    deps,
  });
  assert.equal(suiToSolana.status, 'invalid');
  assert.match(suiToSolana.message, /0x Sui address/i);

  // Passing a Stellar C... address to Solana is rejected
  const stellarToSolana = await resolveCrossChainRecipient({
    rawRecipient: DAVID_STELLAR_MAINNET_VAULT,
    chain: 'solana',
    network: 'mainnet-beta',
    deps,
  });
  assert.equal(stellarToSolana.status, 'invalid');
  assert.match(stellarToSolana.message, /Stellar address/i);

  // Passing a Solana address to Stellar is rejected
  const solanaToStellar = await resolveCrossChainRecipient({
    rawRecipient: DAVID_SOLANA_MAINNET_TREASURY,
    chain: 'stellar',
    network: 'mainnet',
    deps,
  });
  assert.equal(solanaToStellar.status, 'invalid');
  assert.match(solanaToStellar.message, /Solana address/i);
});

test('Turn router isolates XLM, SOL, and SUI @username and .iwallet.sui sends cleanly', () => {
  // Stellar sends (with both @david and david.iwallet.sui) isolate cleanly to stellar_rail
  for (const prompt of [
    'Send 5 XLM to @david',
    'Send 5 XLM to david.iwallet.sui',
    'Send 10 USDC on Stellar to @david',
    'Transfer 2.5 XLM to david.iwallet.sui',
  ]) {
    const domains = classifyTurnDomains(prompt);
    assert.deepEqual(Array.from(domains), ['stellar_rail'], `Prompt "${prompt}" misrouted`);
    const tools = selectStellarSubIntentTools(prompt);
    assert.ok(tools.includes('stellar_prepare_zk_transfer'), `Expected stellar_prepare_zk_transfer for "${prompt}"`);
  }

  // Solana sends (with both @david and david.iwallet.sui) isolate cleanly to solana_rail
  for (const prompt of [
    'Send 0.5 SOL to @david',
    'Send 0.5 SOL to david.iwallet.sui',
    'Send 5 USDC on Solana to @david',
    'Transfer 0.1 SOL to david.iwallet.sui',
  ]) {
    const domains = classifyTurnDomains(prompt);
    assert.deepEqual(Array.from(domains), ['solana_rail'], `Prompt "${prompt}" misrouted`);
    const tools = selectSolanaSubIntentTools(prompt);
    assert.ok(tools.includes('solana_prepare_zk_transfer'), `Expected solana_prepare_zk_transfer for "${prompt}"`);
  }

  // Sui sends stay strictly on Sui transfer (never hijacked by Stellar or Solana)
  for (const prompt of ['Send 5 SUI to @david', 'Send 5 SUI to david.iwallet.sui']) {
    const domains = classifyTurnDomains(prompt);
    assert.ok(domains.has('transfer'), `Expected Sui transfer for "${prompt}"`);
    assert.ok(!domains.has('stellar_rail'));
    assert.ok(!domains.has('solana_rail'));
  }

  // Confirm solana_prepare_zk_transfer is registered in MCP_TOOLS
  assert.ok(
    MCP_TOOLS.some((t) => t.name === 'solana_prepare_zk_transfer'),
    'solana_prepare_zk_transfer must be registered in MCP_TOOLS'
  );
});
