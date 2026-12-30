import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { tryDeterministicToolReply } from '../agent/context-engine.js';
import { sb } from '../supabase.js';
import {
  deriveStellarVaultContractId,
  resolveBoundStellarDeviceOwnerForUser,
  resolveBoundStellarOwnerForUser,
} from '../stellar/stellar-vault.service.js';
import { getStellarEnvironmentConfig } from '../utils/constants.js';
import { NearIntentsService, type SuiAutoBridgeFromStellarInput } from './near-intents.service.js';

const sender = '0x' + '1'.repeat(64);
const principal = '0x' + '2'.repeat(64);
const input: SuiAutoBridgeFromStellarInput = {
  user: { gmail: '', sub: 'test', address: principal, agentId: sender },
  principalKey: principal,
  suiVaultId: sender,
  stellarVaultOwnerAddress: StrKey.encodeContract(Buffer.alloc(32, 3)),
  stellarVaultContractId: StrKey.encodeContract(Buffer.alloc(32, 4)),
  stellarVaultExists: false,
  stellarDeviceG: Keypair.random().publicKey(),
  stellarVaultXlmBalance: 0,
  stellarVaultUsdcBalance: 0,
  desiredAsset: 'SUI',
  desiredSymbol: 'SUI',
  transferAmountUi: 0.02,
  finalRecipientAddress: '0x' + '5'.repeat(64),
  finalRecipientDisplay: '@test',
  isExternalRecipient: false,
};

test('an earlier funded Stellar vault is a recovery hint only, never a funding source', async t => {
  const prevFactory = process.env.STELLAR_VAULT_FACTORY_ID_MAINNET;
  const factory = StrKey.encodeContract(Buffer.alloc(32, 6));
  process.env.STELLAR_VAULT_FACTORY_ID_MAINNET = factory;
  t.after(() => {
    if (prevFactory === undefined) delete process.env.STELLAR_VAULT_FACTORY_ID_MAINNET;
    else process.env.STELLAR_VAULT_FACTORY_ID_MAINNET = prevFactory;
  });
  const oldOwner = Keypair.random().publicKey();
  const oldVault = deriveStellarVaultContractId(
    factory, oldOwner, getStellarEnvironmentConfig('mainnet').networkPassphrase
  );
  const filters: Record<string, string> = {};
  const query = {
    select() { return this; },
    eq(key: string, value: string) { filters[key] = value; return this; },
    order() { return this; },
    limit() { return { data: [{ refund_to: oldOwner }, { refund_to: oldOwner }] }; },
  };
  t.mock.method(sb, 'from', () => query);
  const requests: string[] = [];
  const checked: string[] = [];
  const svc = new NearIntentsService(async url => {
    requests.push(String(url));
    return new Response('{}', { status: 404 });
  }, {
    checkOriginBalanceOnChainFn: async params => {
      const id = params.stellarVaultContractId || '';
      checked.push(id);
      const amount = id === oldVault ? 5 : 0;
      return { available: amount, vaultBalance: amount };
    },
  });
  const plan = await svc.planSuiAutoBridgeFromStellar(input);
  assert.deepEqual(filters, { principal_key: principal, sui_vault_id: sender, origin_chain: 'stellar' });
  assert.equal(checked.filter(id => id === oldVault).length, 1);
  assert.equal(plan.kind, 'unavailable');
  assert.ok(plan.reason.includes(oldVault.slice(-6)));
  assert.ok(plan.reason.includes(oldOwner.slice(-6)));
  assert.ok(plan.reason.includes(input.stellarVaultContractId!.slice(-6)));
  assert.match(plan.reason, /5 XLM/);
  assert.equal(requests.length, 1);
  assert.ok(requests[0]!.endsWith('/accounts/' + input.stellarDeviceG));

  const reply = tryDeterministicToolReply([{
    tool: 'send_asset',
    args: { amount: 0.02, asset: 'SUI', recipientAddress: '@test' },
    result: 'Error sending asset: INSUFFICIENT_IWALLET_BALANCE: ' + plan.reason,
  }], 'send 0.02 sui @test');
  assert.equal(reply, plan.reason);

  const differentPrincipal = await svc.planSuiAutoBridgeFromStellar({ ...input, principalKey: sender });
  assert.equal(differentPrincipal.kind, 'unavailable');
  assert.ok(!differentPrincipal.reason.includes(oldOwner.slice(-6)));
  assert.equal(checked.filter(id => id === oldVault).length, 1);
});

test('a failed Horizon read cannot trigger Stellar activation or an empty balance claim', async () => {
  const svc = new NearIntentsService(async () => new Response('{}', { status: 503 }));
  const plan = await svc.planSuiAutoBridgeFromStellar({
    ...input, stellarVaultExists: true, stellarVaultXlmBalance: 5,
  });
  assert.equal(plan.kind, 'unavailable');
  assert.match(plan.reason, /verify the Stellar account balance/);
});

test('a warm worker follows a vault switch made by the API process', t => {
  const dir = mkdtempSync(join(tmpdir(), 'iwallet-stellar-test-'));
  const file = join(dir, 'bindings.json');
  const previous = process.env.STELLAR_OWNER_BINDINGS_PATH;
  process.env.STELLAR_OWNER_BINDINGS_PATH = file;
  t.after(() => {
    if (previous === undefined) delete process.env.STELLAR_OWNER_BINDINGS_PATH;
    else process.env.STELLAR_OWNER_BINDINGS_PATH = previous;
    unlinkSync(file);
    rmdirSync(dir);
  });
  const key = 'switch@example.com';
  writeFileSync(file, JSON.stringify({
    [key]: input.stellarVaultOwnerAddress, [`device:${key}`]: input.stellarDeviceG,
  }));
  assert.equal(resolveBoundStellarOwnerForUser([key]), input.stellarVaultOwnerAddress);
  assert.equal(resolveBoundStellarDeviceOwnerForUser([key]), input.stellarDeviceG);
  const restored = Keypair.random().publicKey();
  writeFileSync(file, JSON.stringify({ [key]: restored, [`device:${key}`]: restored }));
  assert.equal(resolveBoundStellarOwnerForUser([key]), restored);
  assert.equal(resolveBoundStellarDeviceOwnerForUser([key]), restored);
});
