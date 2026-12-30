import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { Secp256k1Keypair } from '@mysten/sui/keypairs/secp256k1';
import {
  decompressSecp256k1PublicKey,
  deriveZeroDeployEvmIdentityFromSecret,
  isValidEvmAddress,
  toChecksumEvmAddress,
} from './evmZeroDeployClient';

describe('Client-side $0-Deploy EVM Identity Derivation (Polygon, Base, BNB, Arbitrum)', () => {
  it('decompresses secp256k1 generator point G (privkey=1) to the exact canonical Ethereum address', () => {
    const privOne = new Uint8Array(32);
    privOne[31] = 1;
    const kp = Secp256k1Keypair.fromSecretKey(privOne);
    const compressed33 = kp.getPublicKey().toRawBytes();
    const uncompressed64 = decompressSecp256k1PublicKey(compressed33);
    const addrHex =
      '0x' +
      Array.from(keccak_256(uncompressed64).subarray(12, 32))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    // Canonical Ethereum address for private key = 1 (generator point G)
    assert.equal(
      toChecksumEvmAddress(addrHex),
      '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf'
    );
  });

  it('derives deterministic checksummed EVM address shared across all 4 Mainnets', () => {
    const a = deriveZeroDeployEvmIdentityFromSecret('iwallet-test-seed-123');
    const b = deriveZeroDeployEvmIdentityFromSecret('iwallet-test-seed-123');
    const c = deriveZeroDeployEvmIdentityFromSecret('iwallet-different-seed');

    assert.equal(a.address, b.address);
    assert.notEqual(a.address, c.address);
    assert.equal(isValidEvmAddress(a.address), true);
    assert.equal(a.address, toChecksumEvmAddress(a.address));
    assert.deepEqual(a.supportedChains, ['polygon', 'base', 'bnb', 'arbitrum']);
  });
});
