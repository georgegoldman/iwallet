import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { computeIntentHash, generatePoseidonIdentity } from '../zk/prover.js';
import {
  requestProofFromLoopbackMachineSigner,
  resolveLoopbackMachineSignerUrl,
} from '../iwallet_zk.js';
import { startLocalSignerServer } from './server.js';
import {
  listMachineVaultEntries,
  loadSecretFromMachineVault,
  saveSecretToMachineVault,
} from './vault-store.js';

function makeTempVaultDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'iwallet-machine-vault-test-'));
}

describe('Machine-Local ZK Vault & Loopback Signer', () => {
  after(async () => {
    await (globalThis as any).curve_bn128?.terminate?.();
  });
  it('saves, lists, and loads secrets with 0600 permissions and discovers dropped .iwallet-key.json files', async () => {
    const dir = makeTempVaultDir();
    try {
      const id1 = await generatePoseidonIdentity();
      const id2 = await generatePoseidonIdentity();

      const saved = await saveSecretToMachineVault(
        {
          format: 'iwallet-zk-secret-v1',
          zk_secret: id1.zk_secret,
          salt: id1.salt,
          identityHashHex: id1.identityHashHex,
          passkeyAddress: '0x' + 'aa'.repeat(32),
          identityId: '0x' + 'bb'.repeat(32),
        },
        dir
      );

      assert.equal(saved.record.identityHashHex, id1.identityHashHex.toLowerCase());
      const mode = fs.statSync(saved.filePath).mode & 0o777;
      assert.equal(mode, 0o600);

      // Simulate user dropping an exported file with a custom filename straight into ~/.iwallet/zk-keys/
      fs.writeFileSync(
        path.join(dir, 'georgegoldman.iwallet.sui.iwallet-key.json'),
        JSON.stringify({ zk_secret: id2.zk_secret, salt: id2.salt }),
        'utf8'
      );

      const entries = await listMachineVaultEntries(dir);
      assert.equal(entries.length, 2);
      const hashes = new Set(entries.map((e) => e.identityHashHex));
      assert.ok(hashes.has(id1.identityHashHex.toLowerCase()));
      assert.ok(hashes.has(id2.identityHashHex.toLowerCase()));
      // Public metadata only: no secret fields leaked
      assert.equal('zk_secret' in (entries[0] as any), false);
      assert.equal('salt' in (entries[0] as any), false);

      // Lookup works with or without 0x prefix, including dropped custom filename
      const loaded1 = await loadSecretFromMachineVault(id1.identityHashHex.replace(/^0x/, ''), dir);
      assert.equal(loaded1?.zk_secret, id1.zk_secret);
      const loaded2 = await loadSecretFromMachineVault(id2.identityHashHex, dir);
      assert.equal(loaded2?.zk_secret, id2.zk_secret);

      // Rejects mismatched identityHashHex
      await assert.rejects(
        () =>
          saveSecretToMachineVault(
            {
              zk_secret: id1.zk_secret,
              salt: id1.salt,
              identityHashHex: id2.identityHashHex,
            },
            dir
          ),
        /commitment mismatch/i
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces origin allowlist + PNA headers and proves BN254 Groth16 intents strictly on the machine', async () => {
    const dir = makeTempVaultDir();
    const { server, host, port } = await startLocalSignerServer({
      vaultDir: dir,
      port: 0,
    });
    const baseUrl = `http://${host}:${port}`;

    try {
      const identity = await generatePoseidonIdentity();

      // 1. Disallowed origin is rejected with 403
      const blocked = await fetch(`${baseUrl}/health`, {
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(blocked.status, 403);

      // 2. Allowed production origin receives CORS + Private Network Access headers
      const preflight = await fetch(`${baseUrl}/prove`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://iwalletfi.vercel.app',
          'Access-Control-Request-Private-Network': 'true',
        },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://iwalletfi.vercel.app');
      assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');

      // 3. Store key from https://iwalletfi.vercel.app origin
      const storeRes = await fetch(`${baseUrl}/keys/store`, {
        method: 'POST',
        headers: {
          Origin: 'https://iwalletfi.vercel.app',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          secret: {
            format: 'iwallet-zk-secret-v1',
            zk_secret: identity.zk_secret,
            salt: identity.salt,
            identityHashHex: identity.identityHashHex,
          },
        }),
      });
      assert.equal(storeRes.status, 200);
      const storeJson = (await storeRes.json()) as any;
      assert.equal(storeJson.ok, true);
      assert.equal(storeJson.identityHashHex, identity.identityHashHex.toLowerCase());

      // 4. Immediately visible from http://localhost:3000 origin (origin-independent!)
      const statusRes = await fetch(
        `${baseUrl}/keys/status?identityHashHex=${encodeURIComponent(identity.identityHashHex)}`,
        { headers: { Origin: 'http://localhost:3000' } }
      );
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as any;
      assert.equal(statusJson.available, true);
      assert.equal(statusJson.matchedCommitment, identity.identityHashHex.toLowerCase());

      // 5. Tampered intentHash is rejected before proving
      const nonce = crypto.randomBytes(32);
      const nonceHex = `0x${nonce.toString('hex')}`;
      const amountBase = '5000000000';
      const recipient = '0x' + '11'.repeat(32);
      const validIntentHashHex = `0x${Buffer.from(
        computeIntentHash(nonce, BigInt(amountBase), recipient)
      ).toString('hex')}`;

      const tamperedRes = await fetch(`${baseUrl}/prove`, {
        method: 'POST',
        headers: {
          Origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          intent: {
            intentToken: 'tok-tampered',
            identityHashHex: identity.identityHashHex,
            nonceHex,
            amountBase,
            recipient,
            intentHashHex: '0x' + 'ff'.repeat(32),
          },
        }),
      });
      assert.equal(tamperedRes.status, 400);

      // 6. Real Groth16 proof generation succeeds on machine and returns valid 128-byte proof + 64-byte public inputs
      const proveRes = await fetch(`${baseUrl}/prove`, {
        method: 'POST',
        headers: {
          Origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          intent: {
            intentToken: 'tok-valid',
            identityHashHex: identity.identityHashHex,
            nonceHex,
            amountBase,
            recipient,
            intentHashHex: validIntentHashHex,
          },
        }),
      });
      assert.equal(proveRes.status, 200);
      const proveJson = (await proveRes.json()) as any;
      assert.equal(proveJson.ok, true);
      assert.equal(proveJson.source, 'machine-vault');
      assert.equal(proveJson.intentToken, 'tok-valid');
      assert.equal(proveJson.proofBytesHex.replace(/^0x/, '').length, 256); // 128 bytes
      assert.equal(proveJson.publicInputsBytesHex.replace(/^0x/, '').length, 128); // 64 bytes

      // 7. Backend direct loopback client obtains Groth16 proof autonomously without REQUIRES_CLIENT_ZK_PROOF
      const directProof = await requestProofFromLoopbackMachineSigner(
        {
          identityHashHex: identity.identityHashHex,
          nonceHex,
          amountBase,
          recipient,
          intentHashHex: validIntentHashHex,
        },
        baseUrl
      );
      assert.ok(directProof);
      assert.equal(directProof!.nonceHex, nonceHex.toLowerCase());
      assert.equal(directProof!.proofBytesHex.replace(/^0x/, '').length, 256);
      assert.equal(directProof!.publicInputsBytesHex.replace(/^0x/, '').length, 128);

      // 8. Missing key or unreachable/non-loopback signer returns null cleanly (falls back to client proving)
      const missingKeyProof = await requestProofFromLoopbackMachineSigner(
        {
          identityHashHex: '0x' + '22'.repeat(32),
          nonceHex,
          amountBase,
          recipient,
          intentHashHex: validIntentHashHex,
        },
        baseUrl
      );
      assert.equal(missingKeyProof, null);
      assert.equal(resolveLoopbackMachineSignerUrl('https://evil.example:4789'), null);
      assert.equal(resolveLoopbackMachineSignerUrl('http://192.168.1.50:4789'), null);
      assert.equal(resolveLoopbackMachineSignerUrl(baseUrl), baseUrl);

      // 9. Mirrors local chat_dag_nodes, chat_dag_edges, and chat_search_index to machine chat-dag dir
      const roomKey = '0xc85c90080ea3eccc713304952ba152bd802f70ba5e4cd95201205a91bf4a2668';
      const upsertRes = await fetch(`${baseUrl}/chat-dag/upsert`, {
        method: 'POST',
        headers: {
          Origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          roomKey,
          nodes: [{ nodeId: 'n1', roomKey, role: 'user', lamportClock: 1, contentText: 'Hello local DAG' }],
          edges: [],
          searchDocs: [{ nodeId: 'n1', roomKey, contentText: 'Hello local DAG' }],
          syncMeta: { maxLamportClock: 1, syncedSegmentIds: ['seg_1'] },
        }),
      });
      assert.equal(upsertRes.status, 200);
      const upsertJson = (await upsertRes.json()) as any;
      assert.equal(upsertJson.ok, true);
      assert.equal(upsertJson.nodeCount, 1);

      const snapRes = await fetch(
        `${baseUrl}/chat-dag/snapshot?roomKey=${encodeURIComponent(roomKey)}`,
        { headers: { Origin: 'http://localhost:3000' } }
      );
      assert.equal(snapRes.status, 200);
      const snapJson = (await snapRes.json()) as any;
      assert.equal(snapJson.ok, true);
      assert.equal(snapJson.found, true);
      assert.equal(snapJson.snapshot.chat_dag_nodes.length, 1);
      assert.equal(snapJson.snapshot.chat_search_index.length, 1);

      // 10. Replace mode removes stale nodes instead of re-unioning them, and /chat-dag/delete removes room file
      const replaceRes = await fetch(`${baseUrl}/chat-dag/upsert`, {
        method: 'POST',
        headers: {
          Origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          roomKey,
          replace: true,
          nodes: [{ nodeId: 'n2', roomKey, role: 'user', lamportClock: 1, contentText: 'Clean only' }],
          edges: [],
          searchDocs: [{ nodeId: 'n2', roomKey, contentText: 'Clean only' }],
          syncMeta: { maxLamportClock: 1, syncedSegmentIds: ['seg_2'] },
        }),
      });
      assert.equal(replaceRes.status, 200);
      const snapAfterReplace = (await (
        await fetch(`${baseUrl}/chat-dag/snapshot?roomKey=${encodeURIComponent(roomKey)}`, {
          headers: { Origin: 'http://localhost:3000' },
        })
      ).json()) as any;
      assert.deepEqual(
        snapAfterReplace.snapshot.chat_dag_nodes.map((n: any) => n.nodeId),
        ['n2']
      );

      const delRes = await fetch(`${baseUrl}/chat-dag/delete`, {
        method: 'POST',
        headers: {
          Origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ roomKey }),
      });
      assert.equal(delRes.status, 200);
      const delJson = (await delRes.json()) as any;
      assert.equal(delJson.ok, true);
      assert.equal(delJson.deleted, true);

      const snapAfterDel = (await (
        await fetch(`${baseUrl}/chat-dag/snapshot?roomKey=${encodeURIComponent(roomKey)}`, {
          headers: { Origin: 'http://localhost:3000' },
        })
      ).json()) as any;
      assert.equal(snapAfterDel.found, false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
