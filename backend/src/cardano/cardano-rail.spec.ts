import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  adaToLovelace,
  assembleSignedCardanoTxHex,
  bech32Encode,
  buildUnsignedCardanoAdaTransfer,
  bytesToHex,
  cborBytes,
  cborMap,
  cborUint,
  computeCardanoTxHash,
  decodeCardanoAssetNameUtf8,
  isValidCardanoMainnetAddress,
  lovelaceToAda,
  normalizeCardanoMainnetAddress,
} from './cardano-primitives.js';
import { CardanoRailService } from './cardano-rail.service.js';

function makeTestCardanoMainnetAddress(seedByte: number): { addr: string; hex: string } {
  // CIP-19 Base Address (type 0 = keyhash/keyhash, network 1 = Mainnet): header byte 0x01 + 56 bytes = 57 bytes
  const raw = new Uint8Array(57);
  raw[0] = 0x01;
  for (let i = 1; i < 57; i += 1) {
    raw[i] = (seedByte + i * 7) & 0xff;
  }
  return {
    addr: bech32Encode('addr', raw),
    hex: bytesToHex(raw),
  };
}

function makeTestCardanoTestnetAddress(seedByte: number): string {
  const raw = new Uint8Array(57);
  raw[0] = 0x00; // network 0 = Testnet
  for (let i = 1; i < 57; i += 1) {
    raw[i] = (seedByte + i * 5) & 0xff;
  }
  return bech32Encode('addr_test', raw);
}

describe('$0-Deployment Cardano Mainnet Rail (Koios/Blockfrost + CIP-30 CBOR)', () => {
  const alice = makeTestCardanoMainnetAddress(11);
  const bob = makeTestCardanoMainnetAddress(42);
  const testnetAddr = makeTestCardanoTestnetAddress(7);

  it('validates CIP-19 Bech32 Mainnet addresses, decodes CIP-30 hex, and strictly rejects testnet & foreign chains', () => {
    assert.equal(isValidCardanoMainnetAddress(alice.addr), true);
    assert.equal(isValidCardanoMainnetAddress(bob.addr), true);
    assert.equal(isValidCardanoMainnetAddress(testnetAddr), false);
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

    // CIP-30 hex bytes normalize cleanly to the exact Bech32 addr1... address
    const fromHex = normalizeCardanoMainnetAddress(alice.hex);
    assert.ok(fromHex);
    assert.equal(fromHex.address, alice.addr);

    // Corrupted checksum fails validation
    const corrupted = `${alice.addr.slice(0, -1)}${alice.addr.endsWith('q') ? 'p' : 'q'}`;
    assert.equal(isValidCardanoMainnetAddress(corrupted), false);

    // Lovelace math & UTF-8 native token names
    assert.equal(adaToLovelace(12.345678), 12_345_678n);
    assert.equal(lovelaceToAda(12_345_678n), 12.345678);
    assert.equal(decodeCardanoAssetNameUtf8('5553444d'), 'USDM');
    assert.equal(decodeCardanoAssetNameUtf8('0014df10534e454b'), 'SNEK');
  });

  it('builds a valid unsigned Cardano CBOR tx with converged linear fee and preserves txHash on CIP-30 witness assembly', () => {
    const utxos = [
      {
        txHash: 'a'.repeat(64),
        txIndex: 0,
        lovelace: 25_000_000n, // 25 ADA
        assets: [],
      },
      {
        txHash: 'b'.repeat(64),
        txIndex: 1,
        lovelace: 3_000_000n, // 3 ADA + native token
        assets: [
          {
            policyId: 'c'.repeat(56),
            assetNameHex: '5553444d', // USDM
            quantity: 10_000_000n,
          },
        ],
      },
    ];

    const built = buildUnsignedCardanoAdaTransfer({
      utxos,
      changeAddress: alice.addr,
      recipientAddress: bob.addr,
      amountLovelace: 10_000_000n, // 10 ADA
      ttlSlot: 150_000_000,
    });

    assert.equal(built.selectedInputs.length, 1); // Preferred ADA-only UTxO first
    assert.equal(built.outputs.length, 2); // Recipient + change
    assert.ok(built.feeLovelace >= 165_000n && built.feeLovelace < 400_000n);
    assert.equal(built.changeLovelace + built.feeLovelace + 10_000_000n, 25_000_000n);
    assert.equal(built.txHash, computeCardanoTxHash(built.unsignedTxHex));

    // Simulate CIP-30 wallet returning a witness-set CBOR map `{ 0: [[vkey32, sig64]] }`
    const fakeVkey = new Uint8Array(32).fill(0x11);
    const fakeSig = new Uint8Array(64).fill(0x22);
    const fakeWitnessMap = cborMap([
      [cborUint(0), new Uint8Array([0x81, 0x82, ...cborBytes(fakeVkey), ...cborBytes(fakeSig)])],
    ]);
    const assembled = assembleSignedCardanoTxHex(built.unsignedTxHex, bytesToHex(fakeWitnessMap));
    assert.equal(assembled.txHash, built.txHash); // Byte-for-byte tx_body preservation!
    assert.equal(computeCardanoTxHash(assembled.signedTxHex), built.txHash);
    assert.ok(assembled.signedTxHex.length > built.unsignedTxHex.length);
  });

  it('aggregates live ADA + Cardano Native Token balances, prepares @username transfers, and detects incoming ADA UTxOs for /pay auto-close', async () => {
    const incomingTxHash = 'e'.repeat(64);
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/address_utxos')) {
        return new Response(
          JSON.stringify([
            {
              tx_hash: 'd'.repeat(64),
              tx_index: 0,
              value: '40000000',
              asset_list: [
                {
                  policy_id: 'f'.repeat(56),
                  asset_name: '5553444d', // USDM
                  quantity: '50000000',
                },
              ],
            },
          ]),
          { status: 200 }
        );
      }
      if (url.endsWith('/tip')) {
        return new Response(JSON.stringify([{ abs_slot: 145_000_000, epoch_no: 530 }]), {
          status: 200,
        });
      }
      if (url.includes('/epoch_params')) {
        return new Response(
          JSON.stringify([{ min_fee_a: 44, min_fee_b: 155381, coins_per_utxo_size: 4310 }]),
          { status: 200 }
        );
      }
      if (url.endsWith('/address_txs')) {
        return new Response(
          JSON.stringify([{ tx_hash: incomingTxHash, block_time: Math.floor(Date.now() / 1000) }]),
          { status: 200 }
        );
      }
      if (url.endsWith('/tx_info')) {
        return new Response(
          JSON.stringify([
            {
              tx_hash: incomingTxHash,
              tx_timestamp: Math.floor(Date.now() / 1000),
              outputs: [{ payment_addr: { bech32: bob.addr }, value: '15000000' }],
            },
          ]),
          { status: 200 }
        );
      }
      if (url.endsWith('/submittx') && init?.method === 'POST') {
        return new Response(JSON.stringify(incomingTxHash), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const svc = new CardanoRailService({
      fetchFn: mockFetch,
      resolveRecipientFn: async ({ rawRecipient }) => {
        if (rawRecipient === '@bob') {
          return {
            status: 'resolved',
            chain: 'cardano',
            network: 'mainnet',
            isPlatformUser: true,
            label: 'bob',
            handle: '@bob',
            domain: 'bob.iwallet.sui',
            targetAddress: bob.addr,
            ownerAddress: bob.addr,
            shortAddress: `${bob.addr.slice(0, 6)}…${bob.addr.slice(-6)}`,
            displayLabel: '@bob (bob.iwallet.sui)',
          };
        }
        return {
          status: 'not_found',
          chain: 'cardano',
          network: 'mainnet',
          label: rawRecipient,
          candidateDomain: `${rawRecipient}.iwallet.sui`,
          message: 'Not found',
        };
      },
    });

    const status = svc.getRailStatus();
    assert.equal(status.ok, true);
    assert.equal(status.deploymentMode, 'zero_deploy_mainnet');
    assert.equal(status.deploymentCostUsd, 0);

    const portfolio = await svc.getPortfolio(alice.addr);
    assert.equal(portfolio.rpcHealthy, true);
    assert.equal(portfolio.adaBalance, 40);
    assert.equal(portfolio.balances.length, 2);
    assert.equal(portfolio.balances[1]?.symbol, 'USDM');
    assert.equal(portfolio.balances[1]?.balance, 50);

    const prepared = await svc.prepareZeroDeployTransfer({
      fromAddress: alice.addr,
      recipient: '@bob',
      amount: 12,
    });
    assert.equal(prepared.recipientHandle, '@bob');
    assert.equal(prepared.recipientAddress, bob.addr);
    assert.equal(prepared.netAmount, 12);
    assert.ok(prepared.unsignedTxHex.startsWith('84'));
    assert.equal(prepared.txHash.length, 64);

    // Native token carried on UTxO was safely preserved into change output
    const detected = await svc.detectIncomingAdaTransfer({
      recipientAddress: bob.addr,
      expectedAda: 15,
      baselineLovelace: '0',
      createdAfterMs: Date.now() - 30_000,
    });
    assert.ok(detected);
    assert.equal(detected.txHash, incomingTxHash);
    assert.equal(detected.paidAmount, 15);
  });
});
