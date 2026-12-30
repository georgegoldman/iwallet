import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assembleSignedCardanoTxHex,
  bech32Encode,
  isValidCardanoMainnetAddress,
  normalizeCardanoMainnetAddress,
} from './cardanoZeroDeployClient';

function makeMainnetAddr(seed: number): { addr: string; hex: string } {
  const bytes = new Uint8Array(57);
  bytes[0] = 0x01; // CIP-19 base address, network 1 (Mainnet)
  for (let i = 1; i < 57; i += 1) bytes[i] = (seed + i * 9) & 0xff;
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return { addr: bech32Encode('addr', bytes), hex };
}

describe('Cardano Mainnet $0-Deploy Client (CIP-19 Bech32 & CIP-30 Witness Assembler)', () => {
  it('validates Mainnet addr1 addresses, decodes CIP-30 hex, and rejects testnet & EVM/Sui addresses', () => {
    const sample = makeMainnetAddr(21);
    assert.equal(isValidCardanoMainnetAddress(sample.addr), true);
    assert.equal(normalizeCardanoMainnetAddress(sample.hex), sample.addr);
    assert.equal(normalizeCardanoMainnetAddress(sample.addr.toUpperCase()), sample.addr);

    // Testnet header (network 0) rejected
    const testnetBytes = new Uint8Array(57);
    testnetBytes[0] = 0x00;
    const testnetAddr = bech32Encode('addr_test', testnetBytes);
    assert.equal(isValidCardanoMainnetAddress(testnetAddr), false);
    assert.equal(normalizeCardanoMainnetAddress(testnetAddr), null);

    // EVM & Sui rejected
    assert.equal(
      isValidCardanoMainnetAddress('0x742d35cc6634c0532925a3b844bc454e4438f44e'),
      false
    );
    assert.equal(
      isValidCardanoMainnetAddress(
        '0x551bedcbc17a5b243273e142156b0656c8750e1a3e216f1329c010793c9efdd7'
      ),
      false
    );
  });

  it('assembles a CIP-30 witness map onto an unsigned CBOR tx while preserving tx_body hash verbatim', () => {
    // Minimal valid 4-element CBOR tx: [ {0: 1}, {}, true, null ] -> 84 a1 00 01 a0 f5 f6
    const unsignedHex = '84a10001a0f5f6';
    // Non-empty witness map { 0: h'aabb' } -> a1 00 42 aabb
    const witnessHex = 'a10042aabb';
    const res1 = assembleSignedCardanoTxHex(unsignedHex, witnessHex);
    const res2 = assembleSignedCardanoTxHex(unsignedHex, 'a10043112233');

    assert.equal(res1.signedTxHex, '84a10001a10042aabbf5f6');
    assert.equal(res1.txHash.length, 64);
    assert.equal(res1.txHash, res2.txHash); // tx_body unchanged -> identical blake2b-256 txHash!
  });
});
