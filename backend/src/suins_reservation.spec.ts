import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalMoveCoinKey, computeIntentHash } from './zk/prover.js';
import { isCallerReservedSuinsOwner, type ReservedSuinsSubnameRow } from './user_data.js';
import { autoMigrateReservedTestnetUserToMainnet } from './iwallet_zk.js';

describe('Mainnet iwallet::vault canonical coin key & coin-bound intent_hash', () => {
  it('formats short Sui coin types identically to Move std::type_name::with_defining_ids<T>()', () => {
    assert.equal(
      canonicalMoveCoinKey('0x2::sui::SUI'),
      '0000000000000000000000000000000000000000000000000000000000000002::sui::SUI'
    );
    assert.equal(
      canonicalMoveCoinKey('0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'),
      'dba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'
    );
    assert.equal(
      canonicalMoveCoinKey('0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI'),
      '0000000000000000000000000000000000000000000000000000000000000002::sui::SUI'
    );
    // Hex-only module names like `beef` or `usdc` must never be mistaken for package addresses
    assert.equal(
      canonicalMoveCoinKey('0xdead::beef::CAFE'),
      '000000000000000000000000000000000000000000000000000000000000dead::beef::CAFE'
    );
    assert.equal(
      canonicalMoveCoinKey('0x2::coin::Coin<0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC>'),
      '0000000000000000000000000000000000000000000000000000000000000002::coin::Coin<dba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC>'
    );
  });

  it('produces distinct coin-bound Groth16 intent hashes for SUI vs USDC and preserves legacy mode when omitted', () => {
    const nonce = new Uint8Array(32).fill(7);
    const recipient = '0x' + '11'.repeat(32);
    const amount = 1_000_000n;

    const legacyHash = computeIntentHash(nonce, amount, recipient);
    const suiHash = computeIntentHash(nonce, amount, recipient, '0x2::sui::SUI');
    const suiPaddedHash = computeIntentHash(
      nonce,
      amount,
      recipient,
      '0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI'
    );
    const usdcHash = computeIntentHash(
      nonce,
      amount,
      recipient,
      '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'
    );

    assert.equal(Buffer.from(suiHash).toString('hex'), Buffer.from(suiPaddedHash).toString('hex'));
    assert.notEqual(Buffer.from(suiHash).toString('hex'), Buffer.from(usdcHash).toString('hex'));
    assert.notEqual(Buffer.from(suiHash).toString('hex'), Buffer.from(legacyHash).toString('hex'));
  });
});

describe('SuiNS Testnet -> Mainnet subdomain reservation ownership & zero-friction auto-migration', () => {
  const davidReservation: ReservedSuinsSubnameRow = {
    subname: 'david',
    parent_domain: 'iwallet.sui',
    reserved_for_gmail: 'georgegoldman.john.o.245299@unn.edu.ng',
    reserved_for_address: '0x1f11b7cf959e41d1ee95a258e724a4cf6170a7cde6e05140a33222309eb7a456',
    reserved_call_name: 'david',
    reserved_pronunciation: 'david',
    reserved_identity_hash_hex: '0x0b86623db2afb22bd35be6a90923868cac633c8c93ac764a399f568f9c8e5d11',
    reserved_identity_hash_le: '0b86623db2afb22bd35be6a90923868cac633c8c93ac764a399f568f9c8e5d11',
    reserved_identity_hash_dec: '7854619471768134599911142261872833638377944424979911718101136824213312800267',
    reserved_passkey_pubkey: 'Ayqg85muFxtwPhIqnyxSQYxHAtVVhs/rpJFN8QaFKL4y',
    reserved_passkey_cred_id: 'u1H-THrRYFwgp-yIJfjSjiuaLII',
    source_network: 'testnet',
    source_suins_name: 'david.iwallet.sui',
    mainnet_claimed_at: null,
    mainnet_claimed_tx: null,
    mainnet_target_address: null,
    created_at: '2026-12-23T00:00:00Z',
  };

  it('allows the original owner by Gmail or Passkey address and blocks other users', () => {
    assert.equal(
      isCallerReservedSuinsOwner(davidReservation, {
        gmail: 'GeorgeGoldman.John.O.245299@unn.edu.ng',
      }),
      true
    );
    assert.equal(
      isCallerReservedSuinsOwner(davidReservation, {
        userAddress: '0x1F11B7CF959E41D1EE95A258E724A4CF6170A7CDE6E05140A33222309EB7A456',
      }),
      true
    );
    assert.equal(
      isCallerReservedSuinsOwner(davidReservation, {
        gmail: 'random.stranger@gmail.com',
        userAddress: '0x' + 'aa'.repeat(32),
      }),
      false
    );
  });

  it('auto-mints Mainnet Vault + <subname>.iwallet.sui for an unclaimed reserved early user and hydrates DB', async () => {
    let mintCalls = 0;
    let suinsCalls = 0;
    let savedDbAgent: any = null;
    let savedUserRec: any = null;
    let claimedPayload: any = null;

    const mintedVaultId = '0x' + '22'.repeat(32);
    const res = await autoMigrateReservedTestnetUserToMainnet(
      { gmail: 'georgegoldman.john.o.245299@unn.edu.ng' },
      {
        network: 'mainnet',
        getReservation: async () => davidReservation,
        getExistingAgents: async () => [],
        inspectSuins: async () => ({
          status: 'not_found',
          name: 'david.iwallet.sui',
          targetAddress: null,
          nftId: null,
          expirationTimestampMs: null,
          isIWalletVault: false,
          ownerAddress: null,
          isUnexpiredNodeNft: false,
        }),
        loadVkBytes: () => new Uint8Array(256).fill(1),
        mintVault: async (p) => {
          mintCalls += 1;
          assert.equal(p.ownerAddress, davidReservation.reserved_for_address);
          assert.equal(Buffer.from(p.identityHashLE).toString('hex'), davidReservation.reserved_identity_hash_le);
          return { identityId: mintedVaultId, digest: 'TxMintDigest111' };
        },
        registerSuins: async (p) => {
          suinsCalls += 1;
          assert.equal(p.subLabel, 'david');
          assert.equal(p.ownerAddress, davidReservation.reserved_for_address);
          return { suinsName: 'david.iwallet.sui', nftId: null, digest: 'TxSuinsDigest222' };
        },
        saveLocalAgent: () => {},
        saveDbAgent: async (rec) => {
          savedDbAgent = rec;
        },
        saveProtocolObj: async () => {},
        saveUserRec: async (rec) => {
          savedUserRec = rec;
        },
        recordVaultTx: async () => true,
        markClaimed: async (p) => {
          claimedPayload = p;
        },
        invalidatePlatformCache: async () => {},
      }
    );

    assert.ok(res);
    assert.equal(mintCalls, 1);
    assert.equal(suinsCalls, 1);
    assert.equal(res.identityId, mintedVaultId);
    assert.equal(res.suinsName, 'david.iwallet.sui');
    assert.equal(res.adoptedExistingOnChain, false);
    assert.equal(savedDbAgent?.suinsName, 'david.iwallet.sui');
    assert.equal(savedDbAgent?.identityId, mintedVaultId);
    assert.equal(savedUserRec?.iwalletSuinsName, 'david.iwallet.sui');
    const prefs = JSON.parse(savedUserRec?.preferencesJson || '{}');
    assert.equal(prefs.passkeyPublicKey, davidReservation.reserved_passkey_pubkey);
    assert.equal(prefs.passkeyCredentialId, davidReservation.reserved_passkey_cred_id);
    assert.equal(claimedPayload?.label, 'david');
    assert.equal(claimedPayload?.targetAddress, mintedVaultId);
  });

  it('adopts an existing live Mainnet Vault across DBs (e.g. localhost -> production) without minting a duplicate', async () => {
    let mintCalls = 0;
    let suinsCalls = 0;
    const existingVaultId = '0x' + '33'.repeat(32);

    const res = await autoMigrateReservedTestnetUserToMainnet(
      { gmail: 'georgegoldman.john.o.245299@unn.edu.ng' },
      {
        network: 'mainnet',
        getReservation: async () => davidReservation,
        getExistingAgents: async () => [],
        inspectSuins: async () => ({
          status: 'found',
          name: 'david.iwallet.sui',
          targetAddress: existingVaultId,
          nftId: null,
          expirationTimestampMs: null,
          isIWalletVault: true,
          ownerAddress: davidReservation.reserved_for_address,
          isUnexpiredNodeNft: false,
        }),
        fetchOnChainVault: async () => ({
          identityId: existingVaultId,
          name: 'david_1f11b7_a456',
          owner: davidReservation.reserved_for_address!,
          userOwnerAddress: davidReservation.reserved_for_address!,
          identityHashHex: davidReservation.reserved_identity_hash_hex!,
          objectType: '0x6b85b2199bc3f72570092d10d5bbca10840674c90d4964d974eae740f077d1fd::vault::Vault',
          stagedBagId: '',
          stagedBagSize: 0,
          activePolicy: {
            budgetCapMist: '500000000',
            budgetCapSui: 0.5,
            amountSpentMist: '0',
            amountSpentSui: 0,
            remainingMist: '500000000',
            allowRecipients: [],
            expirationMs: Date.now() + 86400_000,
            isExpired: false,
          },
          storedAgent: null,
        }),
        mintVault: async () => {
          mintCalls += 1;
          throw new Error('must not mint duplicate');
        },
        registerSuins: async () => {
          suinsCalls += 1;
          throw new Error('must not re-register');
        },
        saveLocalAgent: () => {},
        saveDbAgent: async () => {},
        saveProtocolObj: async () => {},
        saveUserRec: async () => {},
        recordVaultTx: async () => true,
        markClaimed: async () => {},
        invalidatePlatformCache: async () => {},
      }
    );

    assert.ok(res);
    assert.equal(mintCalls, 0);
    assert.equal(suinsCalls, 0);
    assert.equal(res.adoptedExistingOnChain, true);
    assert.equal(res.identityId, existingVaultId);
    assert.equal(res.suinsName, 'david.iwallet.sui');
  });

  it('never zombie-recreates an already-claimed reservation (e.g. after intentional agent deletion) and skips testnet', async () => {
    const claimedRow: ReservedSuinsSubnameRow = {
      ...davidReservation,
      mainnet_claimed_at: '2026-12-23T18:00:00.000Z',
    };
    const resClaimed = await autoMigrateReservedTestnetUserToMainnet(
      { gmail: 'georgegoldman.john.o.245299@unn.edu.ng' },
      {
        network: 'mainnet',
        getReservation: async () => claimedRow,
      }
    );
    assert.equal(resClaimed, null);

    const resTestnet = await autoMigrateReservedTestnetUserToMainnet(
      { gmail: 'georgegoldman.john.o.245299@unn.edu.ng' },
      {
        network: 'testnet',
        getReservation: async () => davidReservation,
      }
    );
    assert.equal(resTestnet, null);
  });

  it('coalesces concurrent Mainnet auto-migration requests for the same email via in-flight mutex', async () => {
    let mintCalls = 0;
    const mintedVaultId = '0x' + '44'.repeat(32);
    const deps = {
      network: 'mainnet',
      getReservation: async () => davidReservation,
      getExistingAgents: async () => [],
      inspectSuins: async () => ({
        status: 'not_found' as const,
        name: 'david.iwallet.sui',
        targetAddress: null,
        nftId: null,
        expirationTimestampMs: null,
        isIWalletVault: false,
        ownerAddress: null,
        isUnexpiredNodeNft: false,
      }),
      loadVkBytes: () => new Uint8Array(256).fill(1),
      mintVault: async () => {
        mintCalls += 1;
        await new Promise((r) => setTimeout(r, 40));
        return { identityId: mintedVaultId, digest: 'TxConcurrent1' };
      },
      registerSuins: async () => ({
        suinsName: 'david.iwallet.sui',
        nftId: null,
        digest: 'TxConcurrent2',
      }),
      saveLocalAgent: () => {},
      saveDbAgent: async () => {},
      saveProtocolObj: async () => {},
      saveUserRec: async () => {},
      recordVaultTx: async () => true,
      markClaimed: async () => {},
      invalidatePlatformCache: async () => {},
    };

    const [a, b] = await Promise.all([
      autoMigrateReservedTestnetUserToMainnet({ gmail: 'georgegoldman.john.o.245299@unn.edu.ng' }, deps),
      autoMigrateReservedTestnetUserToMainnet({ gmail: 'GEORGEGOLDMAN.JOHN.O.245299@UNN.EDU.NG' }, deps),
    ]);

    assert.equal(mintCalls, 1);
    assert.equal(a?.identityId, mintedVaultId);
    assert.equal(b?.identityId, mintedVaultId);
  });

  it('prefers adopting an already-live Mainnet handle when a user owns multiple reserved handles (e.g. georgegoldman + goldman)', async () => {
    const georgePasskey = '0xc85c90080ea3eccc713304952ba152bd802f70ba5e4cd95201205a91bf4a2668';
    const georgePub = 'AtPZjJohURT4Jouc+ErVGwWzJsJIhGSrReAbp/wgOXwU';
    const georgeCred = 'd4vBs6j0GUTKsRj_H0XrGaFLut4';
    const goldmanVaultId = '0x04865bfcef9b90ac991666603378be95715c7748c8d277c9c7c44b87ad8f0c9a';

    const georgeRow: ReservedSuinsSubnameRow = {
      subname: 'georgegoldman',
      parent_domain: 'iwallet.sui',
      reserved_for_gmail: 'georgegoldmanjohn.o@gmail.com',
      reserved_for_address: georgePasskey,
      reserved_call_name: 'georgegoldman',
      reserved_pronunciation: 'georgegoldman',
      reserved_identity_hash_hex: '0x5ffbca9122dd4dfc3f37f0d83f987bbff0112c6405c58392ff6b34803c397e24',
      reserved_identity_hash_le: '5ffbca9122dd4dfc3f37f0d83f987bbff0112c6405c58392ff6b34803c397e24',
      reserved_identity_hash_dec: '16506280309799771937586141129523519467047894561232946308529535468572456450911',
      reserved_passkey_pubkey: georgePub,
      reserved_passkey_cred_id: georgeCred,
      source_network: 'testnet',
      source_suins_name: 'georgegoldman.iwallet.sui',
      mainnet_claimed_at: null,
      mainnet_claimed_tx: null,
      mainnet_target_address: null,
      created_at: '2026-12-23T00:00:00Z',
    };
    const goldmanRow: ReservedSuinsSubnameRow = {
      ...georgeRow,
      subname: 'goldman',
      reserved_call_name: 'goldman',
      reserved_pronunciation: 'goldman',
      reserved_identity_hash_hex: '0xd0284f3fde7a8364babeb839e166f09c9ea457995773ba89979207d5288bbb2f',
      reserved_identity_hash_le: 'd0284f3fde7a8364babeb839e166f09c9ea457995773ba89979207d5288bbb2f',
      reserved_identity_hash_dec: '21590064728101782020122262753397386788806918013716411760164935164732065654992',
      source_network: 'mainnet',
      source_suins_name: 'goldman.iwallet.sui',
    };

    // Nobody else can claim either handle
    assert.equal(isCallerReservedSuinsOwner(georgeRow, { gmail: 'other@gmail.com' }), false);
    assert.equal(isCallerReservedSuinsOwner(goldmanRow, { gmail: 'other@gmail.com' }), false);
    assert.equal(isCallerReservedSuinsOwner(georgeRow, { gmail: 'georgegoldmanjohn.o@gmail.com' }), true);
    assert.equal(isCallerReservedSuinsOwner(goldmanRow, { gmail: 'georgegoldmanjohn.o@gmail.com' }), true);

    let mintCalls = 0;
    let claimedLabel = '';

    const res = await autoMigrateReservedTestnetUserToMainnet(
      { gmail: 'georgegoldmanjohn.o@gmail.com' },
      {
        network: 'mainnet',
        listReservations: async () => [georgeRow, goldmanRow],
        getExistingAgents: async () => [],
        inspectSuins: async (domain) =>
          domain === 'goldman.iwallet.sui'
            ? {
                status: 'found',
                name: 'goldman.iwallet.sui',
                targetAddress: goldmanVaultId,
                nftId: null,
                expirationTimestampMs: null,
                isIWalletVault: true,
                ownerAddress: georgePasskey,
                isUnexpiredNodeNft: false,
              }
            : {
                status: 'not_found',
                name: domain,
                targetAddress: null,
                nftId: null,
                expirationTimestampMs: null,
                isIWalletVault: false,
                ownerAddress: null,
                isUnexpiredNodeNft: false,
              },
        fetchOnChainVault: async () => ({
          identityId: goldmanVaultId,
          name: 'goldman_c85c90_2668',
          owner: georgePasskey,
          userOwnerAddress: georgePasskey,
          identityHashHex: goldmanRow.reserved_identity_hash_hex!,
          objectType: '0x6b85b2199bc3f72570092d10d5bbca10840674c90d4964d974eae740f077d1fd::vault::Vault',
          stagedBagId: '',
          stagedBagSize: 0,
          activePolicy: {
            budgetCapMist: '500000000',
            budgetCapSui: 0.5,
            amountSpentMist: '0',
            amountSpentSui: 0,
            remainingMist: '500000000',
            allowRecipients: [],
            expirationMs: Date.now() + 86400_000,
            isExpired: false,
          },
          storedAgent: null,
        }),
        mintVault: async () => {
          mintCalls += 1;
          throw new Error('should adopt live goldman.iwallet.sui instead of minting georgegoldman');
        },
        saveLocalAgent: () => {},
        saveDbAgent: async () => {},
        saveProtocolObj: async () => {},
        saveUserRec: async () => {},
        recordVaultTx: async () => true,
        markClaimed: async (p) => {
          claimedLabel = p.label;
        },
        invalidatePlatformCache: async () => {},
      }
    );

    assert.ok(res);
    assert.equal(mintCalls, 0);
    assert.equal(res.adoptedExistingOnChain, true);
    assert.equal(res.suinsName, 'goldman.iwallet.sui');
    assert.equal(res.identityId, goldmanVaultId);
    assert.equal(claimedLabel, 'goldman');
  });

  it('skips silent auto-mint when stale old-domain Passkey pubkey was cleared so user mints a fresh Passkey on the new domain while keeping handle protected', async () => {
    const clearedRow: ReservedSuinsSubnameRow = {
      ...davidReservation,
      subname: 'progress',
      reserved_for_gmail: 'madumereprogress@gmail.com',
      reserved_passkey_pubkey: null,
      reserved_passkey_cred_id: null,
      reserved_call_name: 'progress',
      reserved_pronunciation: 'progress',
      mainnet_claimed_at: null,
      mainnet_claimed_tx: null,
      mainnet_target_address: null,
    };

    // Reservation ownership stays strictly protected by Google email
    assert.equal(
      isCallerReservedSuinsOwner(clearedRow, { gmail: 'madumereprogress@gmail.com' }),
      true
    );
    assert.equal(
      isCallerReservedSuinsOwner(clearedRow, { gmail: 'intruder@gmail.com' }),
      false
    );

    let mintCalls = 0;
    const res = await autoMigrateReservedTestnetUserToMainnet(
      { gmail: 'madumereprogress@gmail.com' },
      {
        network: 'mainnet',
        listReservations: async () => [clearedRow],
        mintVault: async () => {
          mintCalls += 1;
          throw new Error('must not auto-mint without a valid new-domain Passkey');
        },
      }
    );

    assert.equal(res, null);
    assert.equal(mintCalls, 0);
  });
});
