import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { CHUNKED_CHAT_SENTINEL, extractExactLikeLiteral } from '../src/app-db';
import worker from '../src/index';
import { createHarness, type TestHarness } from './helpers';

describe('app-db & storage on real local D1', () => {
  let h: TestHarness;

  before(async () => {
    h = await createHarness(4);
  });

  after(async () => {
    await h.dispose();
  });

  async function post<T = any>(path: string, body: unknown = {}): Promise<{ status: number; json: { ok: boolean; data?: T; error?: string } }> {
    const req = new Request(`https://worker.test${path}`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const res = await worker.fetch(req, h.env, h.ctx);
    return { status: res.status, json: (await res.json()) as { ok: boolean; data?: T; error?: string } };
  }

  it('extractExactLikeLiteral optimizes escaped ciEq patterns while preserving real wildcards', () => {
    assert.equal(extractExactLikeLiteral('user\\_name\\%1\\\\x'), 'user_name%1\\x');
    assert.equal(extractExactLikeLiteral('0xABC123'), '0xABC123');
    assert.equal(extractExactLikeLiteral('%"memwalBackup"%'), null);
    assert.equal(extractExactLikeLiteral('foo_bar'), null);
  });

  it('protocol_objects supports upsert, ignoreDuplicates, and maybeSingle', async () => {
    const first = await post('/v1/db/query', {
      table: 'protocol_objects',
      op: 'upsert',
      onConflict: 'key',
      ignoreDuplicates: true,
      rows: [{ key: 'backend_jwt_session_secret', object_id: 'secret-1', description: 'hmac' }],
    });
    assert.equal(first.status, 200);
    assert.equal(first.json.data.error, null);

    // Second upsert with ignoreDuplicates must NOT overwrite secret-1
    await post('/v1/db/query', {
      table: 'protocol_objects',
      op: 'upsert',
      onConflict: 'key',
      ignoreDuplicates: true,
      rows: [{ key: 'backend_jwt_session_secret', object_id: 'secret-2', description: 'hmac' }],
    });

    const read = await post('/v1/db/query', {
      table: 'protocol_objects',
      op: 'select',
      columns: 'object_id',
      filters: [{ col: 'key', op: 'eq', value: 'backend_jwt_session_secret' }],
      maybeSingle: true,
    });
    assert.equal(read.json.data.error, null);
    assert.equal(read.json.data.data.object_id, 'secret-1');
  });

  it('iwallet_user_agents supports case-insensitive OR lookup via expression index (no full SCAN)', async () => {
    await post('/v1/db/query', {
      table: 'iwallet_user_agents',
      op: 'insert',
      rows: [
        {
          user_address: '0xAbCd1234',
          agent_name: 'Atlas',
          identity_id: '0xIdEnTiTy99',
          identity_hash_hex: '0xdeadbeef',
          authorized_gmail: 'Alice.Example@Gmail.com',
          suins_name: 'atlas.iwallet.sui',
        },
      ],
    });

    const res = await post('/v1/db/query', {
      table: 'iwallet_user_agents',
      op: 'select',
      columns: '*',
      orGroups: [
        [
          { col: 'user_address', op: 'ilike', value: 'alice.example@gmail.com' },
          { col: 'identity_id', op: 'ilike', value: 'alice.example@gmail.com' },
          { col: 'authorized_gmail', op: 'ilike', value: 'alice.example@gmail.com' },
        ],
      ],
      order: [{ col: 'id', ascending: false }],
    });

    assert.equal(res.json.data.error, null);
    assert.equal(res.json.data.data.length, 1);
    assert.equal(res.json.data.data[0].agent_name, 'Atlas');

    // Verify EXPLAIN QUERY PLAN uses expression indexes on lower(...)
    const plan = await h.env.APP_DB!
      .prepare(
        'EXPLAIN QUERY PLAN SELECT * FROM iwallet_user_agents WHERE lower(user_address) = ? OR lower(identity_id) = ? OR lower(authorized_gmail) = ?'
      )
      .bind('a', 'a', 'a')
      .all<{ detail: string }>();
    const details = (plan.results ?? []).map((r) => r.detail).join(' | ');
    assert.match(details, /SEARCH iwallet_user_agents USING INDEX/i);
    assert.doesNotMatch(details, /SCAN iwallet_user_agents/i);
  });

  it('transparently chunks oversized user_records.chat_messages_json (>200KB) and reassembles identically', async () => {
    const bigChat = JSON.stringify(
      Array.from({ length: 1200 }, (_, i) => ({
        role: i % 2 === 0 ? 'user' : 'agent',
        content: `Turn ${i}: ${'x'.repeat(240)}`,
      }))
    );
    assert.ok(bigChat.length > 300_000, 'test payload should exceed chunk threshold');

    const up = await post('/v1/db/query', {
      table: 'user_records',
      op: 'upsert',
      onConflict: 'user_address',
      rows: [
        {
          user_address: '0xchunkuser',
          gmail_email: 'chunk@example.com',
          chat_messages_json: bigChat,
          preferences_json: '{"theme":"dark"}',
        },
      ],
    });
    assert.equal(up.json.data.error, null);

    // Raw column in user_records should store sentinel, while chunks live in user_record_chat_chunks
    const rawRow = await h.env.APP_DB!
      .prepare('SELECT chat_messages_json FROM user_records WHERE user_address = ?')
      .bind('0xchunkuser')
      .first<{ chat_messages_json: string }>();
    assert.equal(rawRow?.chat_messages_json, CHUNKED_CHAT_SENTINEL);

    const chunkCount = await h.env.APP_DB!
      .prepare('SELECT COUNT(*) AS c FROM user_record_chat_chunks WHERE user_address = ?')
      .bind('0xchunkuser')
      .first<{ c: number }>();
    assert.ok((chunkCount?.c ?? 0) >= 2);

    // Reading via API reassembles the exact original string
    const read = await post('/v1/db/query', {
      table: 'user_records',
      op: 'select',
      columns: '*',
      filters: [{ col: 'user_address', op: 'eq', value: '0xchunkuser' }],
      maybeSingle: true,
    });
    assert.equal(read.json.data.error, null);
    assert.equal(read.json.data.data.chat_messages_json, bigChat);

    // Updating to a short chat cleans up chunks
    await post('/v1/db/query', {
      table: 'user_records',
      op: 'update',
      patch: { chat_messages_json: '[]' },
      filters: [{ col: 'user_address', op: 'eq', value: '0xchunkuser' }],
    });
    const afterCleanup = await h.env.APP_DB!
      .prepare('SELECT COUNT(*) AS c FROM user_record_chat_chunks WHERE user_address = ?')
      .bind('0xchunkuser')
      .first<{ c: number }>();
    assert.equal(afterCleanup?.c, 0);
  });

  it('autopilot tables auto-generate UUIDs, coerce booleans, and return inserted/updated rows', async () => {
    const ins = await post('/v1/db/query', {
      table: 'autopilot_sessions',
      op: 'insert',
      rows: [
        {
          parent_identity_id: '0xparent1',
          session_vault_id: '0xvault1',
          keeper_address: '0xkeeper1',
          owner_address: '0xOwner1',
          risk_tier: 'MODERATE',
          initial_deposit_usd: 500,
          high_water_equity_usd: 500,
          paper_trade: true,
          status: 'ACTIVE',
          expires_at: '2027-01-01T00:00:00.000Z',
        },
      ],
      returning: '*',
      single: true,
    });
    assert.equal(ins.json.data.error, null);
    const session = ins.json.data.data;
    assert.match(session.id, /^[0-9a-f-]{36}$/i);
    assert.strictEqual(session.paper_trade, true);

    const upd = await post('/v1/db/query', {
      table: 'autopilot_sessions',
      op: 'update',
      patch: { status: 'PAUSED_IN_YIELD', high_water_equity_usd: 540.25 },
      filters: [{ col: 'id', op: 'eq', value: session.id }],
      returning: '*',
      single: true,
    });
    assert.equal(upd.json.data.error, null);
    assert.equal(upd.json.data.data.status, 'PAUSED_IN_YIELD');
    assert.equal(upd.json.data.data.high_water_equity_usd, 540.25);
  });

  it('maps UNIQUE constraint failures to Postgres code 23505 (orchestrator CAS)', async () => {
    const row = {
      scope_key: 'room:1',
      mem_version: 1,
      state_hash: 'hash-v1',
      state_json: { version: 1, ok: true },
    };
    const r1 = await post('/v1/db/query', {
      table: 'orchestrator_state_versions',
      op: 'insert',
      rows: [row],
    });
    assert.equal(r1.json.data.error, null);

    const r2 = await post('/v1/db/query', {
      table: 'orchestrator_state_versions',
      op: 'insert',
      rows: [row],
    });
    assert.equal(r2.json.data.error?.code, '23505');
  });

  it('supports vault_transactions composite upsert, jsonb hydration, multi-OR, and range pagination', async () => {
    await post('/v1/db/query', {
      table: 'vault_transactions',
      op: 'upsert',
      onConflict: 'tx_digest,identity_id,action',
      rows: [
        {
          tx_digest: 'digest-1',
          identity_id: '0xvaultA',
          user_address: '0xuserA',
          protocol: 'iwallet',
          action: 'TRANSFER',
          asset_symbol: 'SUI',
          summary: 'Sent 1 SUI',
          metadata_json: { gas: 1000, nested: { ok: true } },
        },
        {
          tx_digest: 'digest-2',
          identity_id: '0xvaultA',
          user_address: '0xuserA',
          protocol: 'cetus',
          action: 'SWAP',
          asset_symbol: 'USDC',
          secondary_asset_symbol: 'SUI',
          summary: 'Swapped USDC -> SUI',
          metadata_json: { slippage: 50 },
        },
      ],
    });

    const q = await post('/v1/db/query', {
      table: 'vault_transactions',
      op: 'select',
      columns: '*',
      orGroups: [
        [{ col: 'identity_id', op: 'ilike', value: '0xvaulta' }],
        [
          { col: 'asset_symbol', op: 'ilike', value: 'sui' },
          { col: 'secondary_asset_symbol', op: 'ilike', value: 'sui' },
        ],
      ],
      order: [{ col: 'id', ascending: false }],
      offset: 0,
      limit: 1,
    });
    assert.equal(q.json.data.error, null);
    assert.equal(q.json.data.data.length, 1);
    assert.deepEqual(q.json.data.data[0].metadata_json, { slippage: 50 });
  });

  it('executes ingest_chat_dag_node and claim_chat_ingest_jobs RPCs faithfully', async () => {
    const n1 = await post('/v1/db/rpc', {
      fn: 'ingest_chat_dag_node',
      args: {
        p_node_id: 'node-1',
        p_room_key: 'Room:Alice',
        p_role: 'user',
        p_node_kind: 'user_prompt',
        p_content_text: 'Send 2 SUI',
        p_content_hash: 'hash-1',
      },
    });
    assert.equal(n1.json.data.error, null);
    assert.deepEqual(n1.json.data.data, [
      { node_id: 'node-1', lamport_clock: 1, inserted: true, queued: true },
    ]);

    const n2 = await post('/v1/db/rpc', {
      fn: 'ingest_chat_dag_node',
      args: {
        p_node_id: 'node-2',
        p_room_key: 'room:alice',
        p_role: 'agent',
        p_node_kind: 'agent_reply',
        p_content_text: 'Done',
        p_content_hash: 'hash-2',
        p_payload_json: { receipts: [{ digest: '0xabc' }] },
      },
    });
    assert.equal(n2.json.data.error, null);
    assert.equal(n2.json.data.data[0].lamport_clock, 2);
    assert.equal(n2.json.data.data[0].inserted, true);

    // Claim queued jobs
    const claim = await post('/v1/db/rpc', {
      fn: 'claim_chat_ingest_jobs',
      args: { p_worker_id: 'worker-1', p_batch_size: 10, p_lease_seconds: 60 },
    });
    assert.equal(claim.json.data.error, null);
    assert.equal(claim.json.data.data.length, 2);
    assert.equal(claim.json.data.data[0].attempts, 1);

    // Second claim while lease is fresh returns 0 jobs
    const claim2 = await post('/v1/db/rpc', {
      fn: 'claim_chat_ingest_jobs',
      args: { p_worker_id: 'worker-2', p_batch_size: 10, p_lease_seconds: 60 },
    });
    assert.equal(claim2.json.data.data.length, 0);
  });

  it('uploads NFT artwork to D1 storage and serves it publicly without bearer auth', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
    await post('/v1/storage/bucket/upsert', { bucket: 'nft-artwork', public: true });
    const up = await post('/v1/storage/upload', {
      bucket: 'nft-artwork',
      path: 'owner1/sample.svg',
      contentType: 'image/svg+xml',
      dataBase64: Buffer.from(svg, 'utf8').toString('base64'),
      upsert: false,
    });
    assert.equal(up.status, 200);
    assert.equal(up.json.data.provider, 'd1');

    // Public GET requires NO Authorization header
    const pubRes = await worker.fetch(
      new Request('https://worker.test/v1/storage/public/nft-artwork/owner1/sample.svg', { method: 'GET' }),
      h.env,
      h.ctx
    );
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.headers.get('content-type'), 'image/svg+xml');
    assert.match(pubRes.headers.get('content-security-policy') || '', /default-src 'none'/);
    assert.equal(await pubRes.text(), svg);

    // Private bucket returns 404 on public GET
    await post('/v1/storage/bucket/upsert', { bucket: 'private-bucket', public: false });
    await post('/v1/storage/upload', {
      bucket: 'private-bucket',
      path: 'secret.txt',
      contentType: 'text/plain',
      dataBase64: Buffer.from('top-secret').toString('base64'),
    });
    const privRes = await worker.fetch(
      new Request('https://worker.test/v1/storage/public/private-bucket/secret.txt', { method: 'GET' }),
      h.env,
      h.ctx
    );
    assert.equal(privRes.status, 404);
  });
});
