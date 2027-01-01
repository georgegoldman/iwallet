import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  Account,
  Address,
  Asset,
  Contract,
  Keypair,
  Operation,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
} from '@stellar/stellar-sdk';
import {
  computeStellarIntentHash,
  deriveStellarVaultContractId,
  i128ToLe16,
  validateClassicAddUsdcTrustlineTx,
  validateClassicSdexSelfSwapTx,
  validateClassicXlmToUsdcConvertTx,
  validateFeeBumpInnerTransaction,
} from './stellar-vault.service.js';
import {
  deriveStellarPasskeyAccountId,
  encodePasskeyAccountSignatureScVal,
} from './stellar-passkey.service.js';
import { StellarAlertBriefService } from './stellar-alert-brief.service.js';
import {
  classifyTurnDomains,
  isDirectWalletBalanceQuery,
  selectStellarSubIntentTools,
} from '../agent/context-engine.js';
import { MCP_TOOLS, MCP_TOOLS_BY_NAME, resolveMcpServerDomain } from '../mcp/tools/index.js';
import { assertTaxonomyIntegrity } from '../agents/taxonomy.js';

describe('Stellar BN254 Groth16 ZK Vault Utilities', () => {
  const sampleFactoryId = StrKey.encodeContract(Buffer.alloc(32, 0xaa));
  const sampleVaultId = StrKey.encodeContract(Buffer.alloc(32, 0x11));
  const sampleTokenId = StrKey.encodeContract(Buffer.alloc(32, 0x22));
  const sampleOtherTokenId = StrKey.encodeContract(Buffer.alloc(32, 0x23));
  const sampleOwner = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x44)).publicKey();
  const sampleOtherOwner = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x45)).publicKey();

  it('derives deterministic unique Stellar C... vault contract IDs per owner & network', () => {
    const netA = 'Test SDF Network ; September 2015';
    const netB = 'Public Global Stellar Network ; September 2015';

    const v1 = deriveStellarVaultContractId(sampleFactoryId, sampleOwner, netA);
    const v1Again = deriveStellarVaultContractId(sampleFactoryId, sampleOwner, netA);
    const v2 = deriveStellarVaultContractId(sampleFactoryId, sampleOtherOwner, netA);
    const vMainnet = deriveStellarVaultContractId(sampleFactoryId, sampleOwner, netB);

    assert.equal(v1, v1Again);
    assert.match(v1, /^C[A-Z2-7]{55}$/);
    assert.notEqual(v1, v2);
    assert.notEqual(v1, vMainnet);
  });

  it('encodes i128 little-endian 16 bytes accurately for stroops & large SAC amounts', () => {
    const small = i128ToLe16(15_000_000n);
    assert.equal(small.length, 16);
    assert.equal(small.readBigUInt64LE(0), 15_000_000n);
    assert.equal(small.readBigUInt64LE(8), 0n);

    const large = (1n << 70n) + 42n;
    const largeBuf = i128ToLe16(large);
    assert.equal(largeBuf.readBigUInt64LE(0), 42n);
    assert.equal(largeBuf.readBigUInt64LE(8), 64n);
  });

  it('computes domain-separated BN254-safe intent hash isolated by vault, token, amount & recipient', () => {
    const nonce = Uint8Array.from(Buffer.alloc(32, 0x33));
    const h1 = computeStellarIntentHash({
      vaultContractId: sampleVaultId,
      tokenContractId: sampleTokenId,
      nonce,
      amountBaseUnits: 15_000_000n,
      recipientAddress: sampleOwner,
      domainTag: 'IWALLET_STELLAR_V1',
    });
    const h2 = computeStellarIntentHash({
      vaultContractId: sampleVaultId,
      tokenContractId: sampleOtherTokenId,
      nonce,
      amountBaseUnits: 15_000_000n,
      recipientAddress: sampleOwner,
      domainTag: 'IWALLET_STELLAR_V1',
    });
    const h3 = computeStellarIntentHash({
      vaultContractId: sampleVaultId,
      tokenContractId: sampleTokenId,
      nonce,
      amountBaseUnits: 15_000_001n,
      recipientAddress: sampleOwner,
      domainTag: 'IWALLET_STELLAR_V1',
    });
    const h4 = computeStellarIntentHash({
      vaultContractId: sampleVaultId,
      tokenContractId: sampleTokenId,
      nonce,
      amountBaseUnits: 15_000_000n,
      recipientAddress: sampleOtherOwner,
      domainTag: 'IWALLET_STELLAR_V1',
    });

    assert.equal(h1.length, 32);
    assert.ok(h1[0]! <= 0x1f, 'MSB must be masked <= 0x1F to stay strictly < BN254_R');
    assert.notDeepEqual(h1, h2);
    assert.notDeepEqual(h1, h3);
    assert.notDeepEqual(h1, h4);

    // V2 deadline-bound intent hash must isolate validUntil and differ from V1
    const hv2a = computeStellarIntentHash({
      vaultContractId: sampleVaultId,
      tokenContractId: sampleTokenId,
      nonce,
      amountBaseUnits: 15_000_000n,
      recipientAddress: sampleOwner,
      validUntil: 1_800_000_500n,
      domainTag: 'IWALLET_STELLAR_V2',
    });
    const hv2b = computeStellarIntentHash({
      vaultContractId: sampleVaultId,
      tokenContractId: sampleTokenId,
      nonce,
      amountBaseUnits: 15_000_000n,
      recipientAddress: sampleOwner,
      validUntil: 1_800_000_501n,
      domainTag: 'IWALLET_STELLAR_V2',
    });
    assert.ok(hv2a[0]! <= 0x1f);
    assert.notDeepEqual(hv2a, h1);
    assert.notDeepEqual(hv2a, hv2b);
  });

  it('blocks inflated fee-bump fees, non-refundable resourceFee drains, spoofed create_vault owners, and unauthorized targets', () => {
    const netPass = 'Public Global Stellar Network ; September 2015';
    const ownerAcc = new Account(sampleOwner, '1');
    const factory = new Contract(sampleFactoryId);
    const idBuf = Buffer.alloc(32, 0x11);
    const expectedVault = deriveStellarVaultContractId(sampleFactoryId, sampleOwner, netPass);

    const buildTx = (fee: string, op: any, resourceFee?: number) => {
      const builder = new TransactionBuilder(ownerAcc, {
        fee,
        networkPassphrase: netPass,
      })
        .addOperation(op)
        .setTimeout(60);
      if (resourceFee !== undefined) {
        const sdata = new SorobanDataBuilder()
          .setResourceFee(resourceFee)
          .setResources(1000, 100, 100)
          .build();
        builder.setSorobanData(sdata);
      }
      return builder.build();
    };

    const validCreate = buildTx(
      '1000000',
      factory.call(
        'create_vault',
        Address.fromString(sampleOwner).toScVal(),
        nativeToScVal(idBuf, { type: 'bytes' }),
        nativeToScVal(50_000_000n, { type: 'i128' }),
        nativeToScVal(200_000_000n, { type: 'i128' })
      ),
      500_000
    );

    const ok = validateFeeBumpInnerTransaction({
      parsed: validCreate,
      factoryContractId: sampleFactoryId,
      networkPassphrase: netPass,
      maxFeeBumpStroops: 5_000_000,
      maxResourceFeeStroops: 4_500_000,
    });
    assert.equal(ok.isCreateVault, true);
    assert.equal(ok.expectedVaultId, expectedVault);
    assert.ok(ok.feeBumpMaxFeeStroops <= 5_000_000);

    // 1. Inflated parsed.fee rejected
    const inflatedFee = buildTx(
      '500000000',
      factory.call(
        'create_vault',
        Address.fromString(sampleOwner).toScVal(),
        nativeToScVal(idBuf, { type: 'bytes' }),
        nativeToScVal(50_000_000n, { type: 'i128' }),
        nativeToScVal(200_000_000n, { type: 'i128' })
      )
    );
    assert.throws(
      () =>
        validateFeeBumpInnerTransaction({
          parsed: inflatedFee,
          factoryContractId: sampleFactoryId,
          networkPassphrase: netPass,
          maxFeeBumpStroops: 5_000_000,
          maxResourceFeeStroops: 4_500_000,
        }),
      /FEE_BUMP_CAP_EXCEEDED/
    );

    // 2. Inflated non-refundable Soroban resourceFee rejected even when total fee <= maxFeeBumpStroops
    const inflatedResourceFee = buildTx(
      '100000',
      factory.call(
        'create_vault',
        Address.fromString(sampleOwner).toScVal(),
        nativeToScVal(idBuf, { type: 'bytes' }),
        nativeToScVal(50_000_000n, { type: 'i128' }),
        nativeToScVal(200_000_000n, { type: 'i128' })
      ),
      4_800_000
    );
    assert.throws(
      () =>
        validateFeeBumpInnerTransaction({
          parsed: inflatedResourceFee,
          factoryContractId: sampleFactoryId,
          networkPassphrase: netPass,
          maxFeeBumpStroops: 5_000_000,
          maxResourceFeeStroops: 4_500_000,
        }),
      /RESOURCE_FEE_CAP_EXCEEDED/
    );

    // 3. Spoofed create_vault owner arg != tx source rejected
    const spoofedOwner = buildTx(
      '500000',
      factory.call(
        'create_vault',
        Address.fromString(sampleOtherOwner).toScVal(),
        nativeToScVal(idBuf, { type: 'bytes' }),
        nativeToScVal(50_000_000n, { type: 'i128' }),
        nativeToScVal(200_000_000n, { type: 'i128' })
      )
    );
    assert.throws(
      () =>
        validateFeeBumpInnerTransaction({
          parsed: spoofedOwner,
          factoryContractId: sampleFactoryId,
          networkPassphrase: netPass,
          maxFeeBumpStroops: 5_000_000,
          maxResourceFeeStroops: 4_500_000,
        }),
      /CREATE_VAULT_OWNER_MISMATCH/
    );

    // 4. Unauthorized contract invocation rejected
    const rogueContract = new Contract(sampleTokenId);
    const rogueTx = buildTx('500000', rogueContract.call('transfer'));
    assert.throws(
      () =>
        validateFeeBumpInnerTransaction({
          parsed: rogueTx,
          factoryContractId: sampleFactoryId,
          networkPassphrase: netPass,
          maxFeeBumpStroops: 5_000_000,
          maxResourceFeeStroops: 4_500_000,
        }),
      /rejected unauthorized target/
    );

    // 5. Official SAC deposit strictly into the signer's own derived vault is allowed; arbitrary targets/sources/zero amounts rejected
    const sacContract = new Contract(sampleTokenId);
    const validDepositTx = buildTx(
      '500000',
      sacContract.call(
        'transfer',
        Address.fromString(sampleOwner).toScVal(),
        Address.fromString(expectedVault).toScVal(),
        nativeToScVal(10_000_000n, { type: 'i128' })
      ),
      300_000
    );
    const depositOk = validateFeeBumpInnerTransaction({
      parsed: validDepositTx,
      factoryContractId: sampleFactoryId,
      networkPassphrase: netPass,
      allowedDepositTokenContracts: [sampleTokenId],
      maxFeeBumpStroops: 5_000_000,
      maxResourceFeeStroops: 4_500_000,
    });
    assert.equal(depositOk.isVaultDepositTransfer, true);
    assert.equal(depositOk.depositTargetVaultId, expectedVault);

    const wrongDestDepositTx = buildTx(
      '500000',
      sacContract.call(
        'transfer',
        Address.fromString(sampleOwner).toScVal(),
        Address.fromString(sampleOtherOwner).toScVal(),
        nativeToScVal(10_000_000n, { type: 'i128' })
      )
    );
    assert.throws(
      () =>
        validateFeeBumpInnerTransaction({
          parsed: wrongDestDepositTx,
          factoryContractId: sampleFactoryId,
          networkPassphrase: netPass,
          allowedDepositTokenContracts: [sampleTokenId],
          maxFeeBumpStroops: 5_000_000,
          maxResourceFeeStroops: 4_500_000,
        }),
      /DEPOSIT_VAULT_MISMATCH/
    );

    const wrongSourceDepositTx = buildTx(
      '500000',
      sacContract.call(
        'transfer',
        Address.fromString(sampleOtherOwner).toScVal(),
        Address.fromString(expectedVault).toScVal(),
        nativeToScVal(10_000_000n, { type: 'i128' })
      )
    );
    assert.throws(
      () =>
        validateFeeBumpInnerTransaction({
          parsed: wrongSourceDepositTx,
          factoryContractId: sampleFactoryId,
          networkPassphrase: netPass,
          allowedDepositTokenContracts: [sampleTokenId],
          maxFeeBumpStroops: 5_000_000,
          maxResourceFeeStroops: 4_500_000,
        }),
      /DEPOSIT_SOURCE_MISMATCH/
    );

    const zeroAmountDepositTx = buildTx(
      '500000',
      sacContract.call(
        'transfer',
        Address.fromString(sampleOwner).toScVal(),
        Address.fromString(expectedVault).toScVal(),
        nativeToScVal(0n, { type: 'i128' })
      )
    );
    assert.throws(
      () =>
        validateFeeBumpInnerTransaction({
          parsed: zeroAmountDepositTx,
          factoryContractId: sampleFactoryId,
          networkPassphrase: netPass,
          allowedDepositTokenContracts: [sampleTokenId],
          maxFeeBumpStroops: 5_000_000,
          maxResourceFeeStroops: 4_500_000,
        }),
      /DEPOSIT_AMOUNT_INVALID/
    );
  });

  it('routes Stellar chat & voice intents cleanly into stellar_rail without Sui collision', () => {
    const balanceDomains = classifyTurnDomains('What is my Stellar XLM balance?');
    assert.ok(balanceDomains.has('stellar_rail'));
    assert.ok(!balanceDomains.has('wallet_balance'));
    assert.equal(isDirectWalletBalanceQuery('What is my Stellar XLM balance?'), false);

    const balTools = selectStellarSubIntentTools('What is my Stellar XLM balance?');
    assert.ok(balTools.includes('stellar_get_zk_vault'));

    const sendTools = selectStellarSubIntentTools(
      `Send 2.5 XLM to ${sampleOwner}`
    );
    assert.ok(sendTools.includes('stellar_prepare_zk_transfer'));

    const histTools = selectStellarSubIntentTools('Show my recent Stellar transactions');
    assert.ok(histTools.includes('stellar_get_history'));

    const mktTools = selectStellarSubIntentTools('What is the price of XLM right now?');
    assert.ok(mktTools.includes('stellar_coingecko_market'));

    const faucetTools = selectStellarSubIntentTools('Fund my Stellar testnet vault with faucet');
    assert.ok(faucetTools.includes('stellar_testnet_faucet'));

    const watchDomains = classifyTurnDomains(
      'Show my current Stellar pool scout rules, watched tokens, and alert thresholds so I can adjust them'
    );
    assert.ok(watchDomains.has('stellar_rail'));
    assert.ok(!watchDomains.has('sui_guard'));

    const watchTools = selectStellarSubIntentTools(
      'Show my current Stellar pool scout rules, watched tokens, and alert thresholds so I can adjust them'
    );
    assert.deepEqual(watchTools, ['stellar_manage_alerts']);

    const watchAquaDomains = classifyTurnDomains('Watch AQUA');
    assert.ok(watchAquaDomains.has('stellar_rail'));
    assert.deepEqual(selectStellarSubIntentTools('Watch AQUA'), ['stellar_manage_alerts']);
  });

  it('registers all 6 Stellar MCP tools cleanly in Layer 4 stellar-soroban server & agent taxonomy', () => {
    assert.doesNotThrow(() => assertTaxonomyIntegrity(MCP_TOOLS));
    for (const name of [
      'stellar_get_zk_vault',
      'stellar_get_history',
      'stellar_prepare_zk_transfer',
      'stellar_coingecko_market',
      'stellar_testnet_faucet',
      'stellar_manage_alerts',
    ]) {
      const def = MCP_TOOLS_BY_NAME.get(name);
      assert.ok(def, `Expected MCP tool ${name} to be registered`);
      assert.equal(def.agent, 'stellar');
      assert.equal(resolveMcpServerDomain(def), 'stellar-soroban');
    }
  });

  it('manages Stellar Always Watching watchlist, thresholds, and toggle states in isolation', () => {
    const svc = new StellarAlertBriefService();
    const added = svc.addWatchlistItems(['$xlm', 'aquarius', sampleTokenId]);
    assert.equal(added.ok, true);
    assert.equal(added.chain, 'stellar');
    assert.ok(added.watchlistTokens.includes('XLM'));
    assert.ok(added.watchlistTokens.includes('AQUA'));
    assert.ok(added.watchlistTokens.includes(sampleTokenId));

    const removed = svc.removeWatchlistItems(['aqua']);
    assert.ok(!removed.watchlistTokens.includes('AQUA'));

    const paused = svc.updateConfig({
      dailyBriefEnabled: false,
      spikeMonitorEnabled: false,
      treasuryWatcherEnabled: false,
      spikeAlertThresholdPct: 12,
    });
    assert.equal(paused.dailyBriefEnabled, false);
    assert.equal(paused.spikeMonitorEnabled, false);
    assert.equal(paused.treasuryWatcherEnabled, false);
    assert.equal(paused.spikeAlertThresholdPct, 12);
  });

  it('derives deterministic Soroban C... Passkey Smart-Account IDs and encodes canonical CAP-0051 WebAuthn & Recovery ScVals', () => {
    const netPass = 'Public Global Stellar Network ; September 2015';
    const saltA = Buffer.alloc(32, 0xaa);
    const saltB = Buffer.alloc(32, 0xbb);
    const pkIdA1 = deriveStellarPasskeyAccountId(sampleOwner, saltA, netPass);
    const pkIdA2 = deriveStellarPasskeyAccountId(sampleOwner, saltA, netPass);
    const pkIdB = deriveStellarPasskeyAccountId(sampleOwner, saltB, netPass);
    assert.ok(pkIdA1.startsWith('C') && pkIdA1.length === 56);
    assert.equal(pkIdA1, pkIdA2);
    assert.notEqual(pkIdA1, pkIdB);

    // WebAuthn ScVal must have sorted fields: authenticator_data, client_data_json, credential_id, signature
    const webauthnScVal = encodePasskeyAccountSignatureScVal({
      kind: 'webauthn',
      credentialIdHex: 'deadbeef',
      authenticatorDataHex: '11'.repeat(37),
      clientDataJsonHex: Buffer.from('{"type":"webauthn.get","challenge":"abc"}').toString('hex'),
      signature64Hex: '22'.repeat(64),
    });
    const vec = (webauthnScVal as any).vec as any[];
    assert.ok(Array.isArray(vec) && vec.length === 2);
    assert.equal(vec[0]!.sym.toString(), 'WebAuthn');
    const mapKeys = (vec[1]!.map as any[]).map((e) => e.key.sym.toString());
    assert.deepEqual(mapKeys, [
      'authenticator_data',
      'client_data_json',
      'credential_id',
      'signature',
    ]);
    assert.ok(webauthnScVal.toXDR('base64').length > 20);

    // RecoveryEd25519 ScVal must have sorted fields: public_key, signature
    const recScVal = encodePasskeyAccountSignatureScVal({
      kind: 'recovery_ed25519',
      publicKeyHex: '33'.repeat(32),
      signature64Hex: '44'.repeat(64),
    });
    const recVec = (recScVal as any).vec as any[];
    assert.ok(Array.isArray(recVec) && recVec.length === 2);
    assert.equal(recVec[0]!.sym.toString(), 'RecoveryEd25519');
    assert.deepEqual(
      (recVec[1]!.map as any[]).map((e) => e.key.sym.toString()),
      ['public_key', 'signature']
    );
    assert.ok(recScVal.toXDR('base64').length > 20);

    // Rejects malformed 63-byte signature
    assert.throws(() =>
      encodePasskeyAccountSignatureScVal({
        kind: 'webauthn',
        credentialIdHex: 'deadbeef',
        authenticatorDataHex: '11'.repeat(37),
        clientDataJsonHex: '7b7d',
        signature64Hex: '22'.repeat(63),
      })
    );
  });

  it('enforces anti-drain Stellar SDEX XLM->USDC self-conversion validator (allows 1-op & 2-op self converts, rejects hijacks)', () => {
    const netPass = 'Public Global Stellar Network ; September 2015';
    const usdcIssuer = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
    const rogueIssuer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x99)).publicKey();
    const usdc = new Asset('USDC', usdcIssuer);
    const rogueUsdc = new Asset('USDC', rogueIssuer);

    // 1. Valid 2-op tx: changeTrust(official USDC) + pathPaymentStrictReceive(XLM -> official USDC, destination === source)
    const tx2Op = new TransactionBuilder(new Account(sampleOwner, '10'), {
      fee: '100',
      networkPassphrase: netPass,
    })
      .addOperation(Operation.changeTrust({ asset: usdc }))
      .addOperation(
        Operation.pathPaymentStrictReceive({
          sendAsset: Asset.native(),
          sendMax: '9.0000000',
          destination: sampleOwner,
          destAsset: usdc,
          destAmount: '1.0000000',
          path: [],
        })
      )
      .setTimeout(180)
      .build();

    const ok2 = validateClassicXlmToUsdcConvertTx({
      parsed: tx2Op,
      usdcIssuer,
      maxFeeBumpStroops: 5_000_000,
    });
    assert.equal(ok2.hasChangeTrust, true);
    assert.equal(ok2.destAmountUsdc, '1.0000000');

    // 2. Valid 1-op tx (when trustline already exists)
    const tx1Op = new TransactionBuilder(new Account(sampleOwner, '10'), {
      fee: '100',
      networkPassphrase: netPass,
    })
      .addOperation(
        Operation.pathPaymentStrictReceive({
          sendAsset: Asset.native(),
          sendMax: '9.0000000',
          destination: sampleOwner,
          destAsset: usdc,
          destAmount: '1.0000000',
          path: [],
        })
      )
      .setTimeout(180)
      .build();
    const ok1 = validateClassicXlmToUsdcConvertTx({
      parsed: tx1Op,
      usdcIssuer,
      maxFeeBumpStroops: 5_000_000,
    });
    assert.equal(ok1.hasChangeTrust, false);

    // 3. Rejects destination !== signer (anti-drain!)
    const drainTx = new TransactionBuilder(new Account(sampleOwner, '10'), {
      fee: '100',
      networkPassphrase: netPass,
    })
      .addOperation(
        Operation.pathPaymentStrictReceive({
          sendAsset: Asset.native(),
          sendMax: '9.0000000',
          destination: sampleOtherOwner,
          destAsset: usdc,
          destAmount: '1.0000000',
          path: [],
        })
      )
      .setTimeout(180)
      .build();
    assert.throws(
      () =>
        validateClassicXlmToUsdcConvertTx({
          parsed: drainTx,
          usdcIssuer,
          maxFeeBumpStroops: 5_000_000,
        }),
      /SDEX_DESTINATION_MISMATCH/
    );

    // 4. Rejects spoofed USDC issuer
    const spoofTx = new TransactionBuilder(new Account(sampleOwner, '10'), {
      fee: '100',
      networkPassphrase: netPass,
    })
      .addOperation(Operation.changeTrust({ asset: rogueUsdc }))
      .addOperation(
        Operation.pathPaymentStrictReceive({
          sendAsset: Asset.native(),
          sendMax: '9.0000000',
          destination: sampleOwner,
          destAsset: rogueUsdc,
          destAmount: '1.0000000',
          path: [],
        })
      )
      .setTimeout(180)
      .build();
    assert.throws(
      () =>
        validateClassicXlmToUsdcConvertTx({
          parsed: spoofTx,
          usdcIssuer,
          maxFeeBumpStroops: 5_000_000,
        }),
      /official Stellar USDC trustline/i
    );

    // 5. Rejects plain payment operation
    const payTx = new TransactionBuilder(new Account(sampleOwner, '10'), {
      fee: '100',
      networkPassphrase: netPass,
    })
      .addOperation(
        Operation.payment({
          destination: sampleOwner,
          asset: Asset.native(),
          amount: '1.0000000',
        })
      )
      .setTimeout(180)
      .build();
    assert.throws(
      () =>
        validateClassicXlmToUsdcConvertTx({
          parsed: payTx,
          usdcIssuer,
          maxFeeBumpStroops: 5_000_000,
        }),
      /Rejected unauthorized Stellar operation/
    );

    // 6. Rejects fee above relayer cap
    const highFeeTx = new TransactionBuilder(new Account(sampleOwner, '10'), {
      fee: '9000000',
      networkPassphrase: netPass,
    })
      .addOperation(
        Operation.pathPaymentStrictReceive({
          sendAsset: Asset.native(),
          sendMax: '9.0000000',
          destination: sampleOwner,
          destAsset: usdc,
          destAmount: '1.0000000',
          path: [],
        })
      )
      .setTimeout(180)
      .build();
    assert.throws(
      () =>
        validateClassicXlmToUsdcConvertTx({
          parsed: highFeeTx,
          usdcIssuer,
          maxFeeBumpStroops: 5_000_000,
        }),
      /FEE_BUMP_CAP_EXCEEDED/
    );

    // 7. Bidirectional strict-send SDEX validator allows USDC -> XLM to self and rejects drain to third party
    const usdcToXlmTx = new TransactionBuilder(new Account(sampleOwner, '10'), {
      fee: '100',
      networkPassphrase: netPass,
    })
      .addOperation(
        Operation.pathPaymentStrictSend({
          sendAsset: usdc,
          sendAmount: '2.0000000',
          destination: sampleOwner,
          destAsset: Asset.native(),
          destMin: '15.0000000',
          path: [],
        })
      )
      .setTimeout(180)
      .build();
    const okRev = validateClassicSdexSelfSwapTx({
      parsed: usdcToXlmTx,
      usdcIssuer,
      maxFeeBumpStroops: 5_000_000,
    });
    assert.equal(okRev.fromSymbol, 'USDC');
    assert.equal(okRev.toSymbol, 'XLM');

    const badDestRevTx = new TransactionBuilder(new Account(sampleOwner, '10'), {
      fee: '100',
      networkPassphrase: netPass,
    })
      .addOperation(
        Operation.pathPaymentStrictSend({
          sendAsset: usdc,
          sendAmount: '2.0000000',
          destination: sampleOtherOwner,
          destAsset: Asset.native(),
          destMin: '15.0000000',
          path: [],
        })
      )
      .setTimeout(180)
      .build();
    assert.throws(
      () =>
        validateClassicSdexSelfSwapTx({
          parsed: badDestRevTx,
          usdcIssuer,
          maxFeeBumpStroops: 5_000_000,
        }),
      /SDEX_DESTINATION_MISMATCH/
    );
  });

  it('strictly validates 0-gas Classic Stellar USDC trustline setup and blocks rogue assets, removal, and multi-op drains', () => {
    const netPass = 'Public Global Stellar Network ; September 2015';
    const usdcIssuer = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
    const sampleOwner = Keypair.random().publicKey();
    const sampleOtherOwner = Keypair.random().publicKey();
    const usdc = new Asset('USDC', usdcIssuer);
    const rogueUsdc = new Asset('USDC', Keypair.random().publicKey());

    const okTrustTx = new TransactionBuilder(new Account(sampleOwner, '10'), {
      fee: '100',
      networkPassphrase: netPass,
    })
      .addOperation(Operation.changeTrust({ asset: usdc }))
      .setTimeout(180)
      .build();
    const ok = validateClassicAddUsdcTrustlineTx({
      parsed: okTrustTx,
      usdcIssuer,
      maxFeeBumpStroops: 5_000_000,
    });
    assert.equal(ok.innerFeeStroops, 100);
    assert.equal(ok.feeBumpMaxFeeStroops, 100_000);

    // Reject rogue USDC issuer
    const rogueTx = new TransactionBuilder(new Account(sampleOwner, '10'), {
      fee: '100',
      networkPassphrase: netPass,
    })
      .addOperation(Operation.changeTrust({ asset: rogueUsdc }))
      .setTimeout(180)
      .build();
    assert.throws(
      () =>
        validateClassicAddUsdcTrustlineTx({
          parsed: rogueTx,
          usdcIssuer,
          maxFeeBumpStroops: 5_000_000,
        }),
      /official Stellar USDC trustline/i
    );

    // Reject trustline removal (limit 0)
    const removeTx = new TransactionBuilder(new Account(sampleOwner, '10'), {
      fee: '100',
      networkPassphrase: netPass,
    })
      .addOperation(Operation.changeTrust({ asset: usdc, limit: '0' }))
      .setTimeout(180)
      .build();
    assert.throws(
      () =>
        validateClassicAddUsdcTrustlineTx({
          parsed: removeTx,
          usdcIssuer,
          maxFeeBumpStroops: 5_000_000,
        }),
      /Trustline removal/i
    );

    // Reject multi-operation piggyback drain
    const multiOpTx = new TransactionBuilder(new Account(sampleOwner, '10'), {
      fee: '100',
      networkPassphrase: netPass,
    })
      .addOperation(Operation.changeTrust({ asset: usdc }))
      .addOperation(
        Operation.payment({
          destination: sampleOtherOwner,
          asset: Asset.native(),
          amount: '5.0000000',
        })
      )
      .setTimeout(180)
      .build();
    assert.throws(
      () =>
        validateClassicAddUsdcTrustlineTx({
          parsed: multiOpTx,
          usdcIssuer,
          maxFeeBumpStroops: 5_000_000,
        }),
      /exactly 1 operation/i
    );

    // Reject non-changeTrust op
    const paymentOnlyTx = new TransactionBuilder(new Account(sampleOwner, '10'), {
      fee: '100',
      networkPassphrase: netPass,
    })
      .addOperation(
        Operation.payment({
          destination: sampleOtherOwner,
          asset: Asset.native(),
          amount: '1.0000000',
        })
      )
      .setTimeout(180)
      .build();
    assert.throws(
      () =>
        validateClassicAddUsdcTrustlineTx({
          parsed: paymentOnlyTx,
          usdcIssuer,
          maxFeeBumpStroops: 5_000_000,
        }),
      /Rejected unauthorized Stellar operation/i
    );

    // Reject fee above ceiling
    const highFeeTx = new TransactionBuilder(new Account(sampleOwner, '10'), {
      fee: '6000000',
      networkPassphrase: netPass,
    })
      .addOperation(Operation.changeTrust({ asset: usdc }))
      .setTimeout(180)
      .build();
    assert.throws(
      () =>
        validateClassicAddUsdcTrustlineTx({
          parsed: highFeeTx,
          usdcIssuer,
          maxFeeBumpStroops: 5_000_000,
        }),
      /FEE_BUMP_CAP_EXCEEDED/
    );
  });
});
