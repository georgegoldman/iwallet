import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCfDbClient, dbBackend, parsePostgrestOr } from './cf-db.client.js';
import { ciEq } from './supabase.js';

describe('cf-db.client', () => {
  it('selects cloudflare backend by default when CF worker URL is configured', () => {
    assert.equal(dbBackend({ CF_MEMORY_WORKER_URL: 'https://w.example.workers.dev' }), 'cloudflare');
    assert.equal(dbBackend({ CF_DB_WORKER_URL: 'https://db.example.workers.dev' }), 'cloudflare');
    assert.equal(dbBackend({ CF_MEMORY_WORKER_URL: 'https://w.example.workers.dev', DB_BACKEND: 'supabase' }), 'supabase');
    assert.equal(dbBackend({}), 'supabase');
  });

  it('parses PostgREST .or() clauses including ciEq escaped quotes/wildcards and commas', () => {
    const expr = [
      ciEq('user_address', '0xAbc_123'),
      ciEq('authorized_gmail', 'alice+tag@example.com'),
      'asset_symbol.ilike.SUI',
      'status.in.(ACTIVE,PAUSED)',
      'revoked_at.is.null',
    ].join(',');

    const parsed = parsePostgrestOr(expr);
    assert.deepEqual(parsed, [
      { col: 'user_address', op: 'ilike', value: '0xAbc\\_123' },
      { col: 'authorized_gmail', op: 'ilike', value: 'alice+tag@example.com' },
      { col: 'asset_symbol', op: 'ilike', value: 'SUI' },
      { col: 'status', op: 'in', value: ['ACTIVE', 'PAUSED'] },
      { col: 'revoked_at', op: 'is', value: null },
    ]);
  });

  it('builds query payloads cleanly and supports both mutable chaining and storage public URLs', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    const client = createCfDbClient({
      baseUrl: 'https://worker.example.workers.dev/',
      token: 'secret-token',
      maxRetries: 0,
      fetchImpl: async (url, init) => {
        const body = JSON.parse(String(init?.body || '{}'));
        calls.push({ url: String(url), body });
        return new Response(
          JSON.stringify({ ok: true, data: { data: [{ id: 1, agent_name: 'Atlas' }], error: null } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });

    // Mutable chain without reassignment (as used in autopilot.store.ts)
    const q = client.from('iwallet_user_agents').select('*').order('id', { ascending: false }).range(0, 9);
    q.or(ciEq('authorized_gmail', 'alice@example.com'));
    const res = await q;

    assert.equal(res.error, null);
    assert.equal(res.data?.length, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, 'https://worker.example.workers.dev/v1/db/query');
    assert.deepEqual(calls[0]!.body, {
      table: 'iwallet_user_agents',
      op: 'select',
      columns: '*',
      orGroups: [[{ col: 'authorized_gmail', op: 'ilike', value: 'alice@example.com' }]],
      order: [{ col: 'id', ascending: false }],
      limit: 10,
      offset: 0,
    });

    const pub = client.storage.from('nft-artwork').getPublicUrl('owner/my image.svg');
    assert.equal(
      pub.data.publicUrl,
      'https://worker.example.workers.dev/v1/storage/public/nft-artwork/owner/my%20image.svg'
    );
  });
});
