import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CfMemoryClient, CfMemoryError, memoryStoreBackend } from './cf-memory.client.js';
import {
  DEFAULT_EMBEDDING_DIMENSIONS,
  conditionEmbedding,
  getEmbeddingDimensions,
} from './embedding.service.js';

function okResponse(data: unknown): Response {
  return new Response(JSON.stringify({ ok: true, data }), { status: 200 });
}

describe('memoryStoreBackend()', () => {
  it('defaults to cloudflare only when CF_MEMORY_WORKER_URL is set, and honours explicit overrides', () => {
    assert.equal(memoryStoreBackend({} as NodeJS.ProcessEnv), 'supabase');
    assert.equal(memoryStoreBackend({ CF_MEMORY_WORKER_URL: 'https://w.example' } as unknown as NodeJS.ProcessEnv), 'cloudflare');
    assert.equal(
      memoryStoreBackend({ CF_MEMORY_WORKER_URL: 'https://w.example', MEMORY_STORE_BACKEND: 'supabase' } as unknown as NodeJS.ProcessEnv),
      'supabase'
    );
    assert.equal(memoryStoreBackend({ MEMORY_STORE_BACKEND: 'Cloudflare' } as unknown as NodeJS.ProcessEnv), 'cloudflare');
  });
});

describe('CfMemoryClient', () => {
  const sleep = async () => {};

  it('sends a bearer token + JSON body to the worker and unwraps `data`', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const client = new CfMemoryClient({
      baseUrl: 'https://w.example/',
      token: 'sekret',
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen = { url, init };
        return okResponse([{ id: 1 }]);
      }) as unknown as typeof fetch,
    });
    const out = await client.post<Array<{ id: number }>>('/v1/facts/list', { a: 1 });
    assert.deepEqual(out, [{ id: 1 }]);
    assert.equal(seen!.url, 'https://w.example/v1/facts/list');
    assert.equal((seen!.init.headers as Record<string, string>).authorization, 'Bearer sekret');
    assert.equal(seen!.init.body, JSON.stringify({ a: 1 }));
  });

  it('retries 5xx / 429 / network errors with backoff but never retries 4xx', async () => {
    let calls = 0;
    const flaky = new CfMemoryClient({
      baseUrl: 'https://w',
      token: 't',
      maxRetries: 2,
      sleep,
      fetchImpl: (async () => {
        calls += 1;
        if (calls === 1) throw new Error('ECONNRESET');
        if (calls === 2) return new Response(JSON.stringify({ ok: false, error: 'busy' }), { status: 503 });
        return okResponse('done');
      }) as unknown as typeof fetch,
    });
    assert.equal(await flaky.post('/v1/x'), 'done');
    assert.equal(calls, 3);

    let c4 = 0;
    const bad = new CfMemoryClient({
      baseUrl: 'https://w',
      token: 't',
      maxRetries: 3,
      sleep,
      fetchImpl: (async () => {
        c4 += 1;
        return new Response(JSON.stringify({ ok: false, error: 'bad scope' }), { status: 400 });
      }) as unknown as typeof fetch,
    });
    await assert.rejects(bad.post('/v1/x'), (e: unknown) => e instanceof CfMemoryError && e.status === 400 && /bad scope/.test(e.message));
    assert.equal(c4, 1);

    let c401 = 0;
    const unauth = new CfMemoryClient({
      baseUrl: 'https://w',
      token: 't',
      sleep,
      fetchImpl: (async () => {
        c401 += 1;
        return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), { status: 401 });
      }) as unknown as typeof fetch,
    });
    await assert.rejects(unauth.post('/v1/x'), /401/);
    assert.equal(c401, 1);
  });

  it('gives up after maxRetries and surfaces the last error', async () => {
    let calls = 0;
    const client = new CfMemoryClient({
      baseUrl: 'https://w',
      token: 't',
      maxRetries: 1,
      sleep,
      fetchImpl: (async () => {
        calls += 1;
        return new Response('boom', { status: 500 });
      }) as unknown as typeof fetch,
    });
    await assert.rejects(client.post('/v1/x'), /500/);
    assert.equal(calls, 2);
  });

  it('aborts attempts that exceed the timeout', async () => {
    const client = new CfMemoryClient({
      baseUrl: 'https://w',
      token: 't',
      timeoutMs: 500,
      maxRetries: 0,
      fetchImpl: ((_url: string, init: RequestInit) =>
        new Promise((_res, rej) => {
          init.signal!.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        })) as unknown as typeof fetch,
    });
    await assert.rejects(client.post('/v1/slow'), /timed out after 500ms/);
  });

  it('requires a URL and token', () => {
    assert.throws(() => new CfMemoryClient({ baseUrl: '', token: 't' }), /CF_MEMORY_WORKER_URL/);
    assert.throws(() => new CfMemoryClient({ baseUrl: 'https://w', token: ' ' }), /CF_MEMORY_API_TOKEN/);
  });
});

describe('EMBEDDING_DIMENSIONS handling', () => {
  it('defaults to 512 and ignores invalid values', () => {
    assert.equal(getEmbeddingDimensions({} as NodeJS.ProcessEnv), DEFAULT_EMBEDDING_DIMENSIONS);
    assert.equal(getEmbeddingDimensions({ EMBEDDING_DIMENSIONS: '1536' } as unknown as NodeJS.ProcessEnv), 1536);
    assert.equal(getEmbeddingDimensions({ EMBEDDING_DIMENSIONS: '999999' } as unknown as NodeJS.ProcessEnv), 512);
    assert.equal(getEmbeddingDimensions({ EMBEDDING_DIMENSIONS: 'abc' } as unknown as NodeJS.ProcessEnv), 512);
  });

  it('validates length, truncates over-long vectors Matryoshka-style and L2-normalizes', () => {
    const exact = conditionEmbedding(Array.from({ length: 512 }, (_, i) => i + 1), 512);
    assert.equal(exact.length, 512);
    assert.ok(Math.abs(Math.hypot(...exact) - 1) < 1e-9);

    const long = Array.from({ length: 1536 }, (_, i) => Math.cos(i));
    const cut = conditionEmbedding(long, 512);
    assert.equal(cut.length, 512);
    assert.ok(Math.abs(Math.hypot(...cut) - 1) < 1e-9);
    const prefixNorm = Math.hypot(...long.slice(0, 512));
    assert.ok(Math.abs(cut[3]! - long[3]! / prefixNorm) < 1e-12);

    assert.throws(() => conditionEmbedding([1, 2, 3], 512), /expected 512/);
    assert.throws(() => conditionEmbedding(undefined, 512), /expected 512/);
  });
});
