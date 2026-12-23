import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import type { Env } from '../src/types';

const root = resolve(import.meta.dirname, '..');

/** Minimal in-memory Vectorize stand-in (namespace-scoped cosine search, metadata filter, 64-byte limits). */
export class FakeVectorize {
  constructor(private readonly dimensions = 4) {}
  readonly store = new Map<string, { id: string; namespace?: string; values: number[]; metadata?: Record<string, unknown> }>();
  /** Simulates a missing Vectorize metadata index: any `filter` silently matches nothing. */
  ignoreFilterSupport = false;
  queries: Array<{ namespace?: string; topK?: number; returnMetadata?: unknown; filter?: unknown }> = [];

  async upsert(vectors: Array<{ id: string; namespace?: string; values: ArrayLike<number>; metadata?: Record<string, unknown> }>) {
    for (const v of vectors) {
      if (new TextEncoder().encode(v.id).length > 64) throw new Error('vector id > 64 bytes');
      if (v.namespace && new TextEncoder().encode(v.namespace).length > 64) throw new Error('namespace > 64 bytes');
      this.store.set(v.id, { id: v.id, namespace: v.namespace, values: Array.from(v.values), metadata: v.metadata });
    }
    return { mutationId: 'm' };
  }
  async query(vec: ArrayLike<number>, opts: { namespace?: string; topK?: number; returnMetadata?: unknown; filter?: Record<string, unknown> } = {}) {
    this.queries.push(opts);
    if ((opts.topK ?? 5) > 50 && opts.returnMetadata === 'all') throw new Error('topK > 50 with metadata');
    const q = Array.from(vec);
    const matches = [...this.store.values()]
      .filter((v) => v.namespace === opts.namespace)
      .filter((v) => !opts.filter || (!this.ignoreFilterSupport && Object.entries(opts.filter).every(([k, val]) => v.metadata?.[k] === val)))
      .map((v) => ({ id: v.id, score: v.values.reduce((s, x, i) => s + x * (q[i] ?? 0), 0), metadata: v.metadata }))
      .sort((a, b) => b.score - a.score)
      .slice(0, opts.topK ?? 5);
    return { count: matches.length, matches };
  }
  async getByIds(ids: string[]) {
    return ids.map((id) => this.store.get(id)).filter(Boolean) as Array<{ id: string; values: number[] }>;
  }
  async deleteByIds(ids: string[]) {
    for (const id of ids) this.store.delete(id);
    return { mutationId: 'd' };
  }
  async describe() {
    return { id: 'fake', name: 'fake', config: { dimensions: this.dimensions, metric: 'cosine' }, vectorsCount: this.store.size };
  }
}

export interface TestHarness {
  env: Env;
  memory: FakeVectorize;
  chat: FakeVectorize;
  ctx: ExecutionContext & { flush(): Promise<void> };
  dispose(): Promise<void>;
}

/** Boots the REAL local D1 (workerd SQLite) with schema.sql applied; Vectorize is faked. */
export async function createHarness(dimensions = 4): Promise<TestHarness> {
  const persist = mkdtempSync(join(tmpdir(), 'memory-worker-d1-'));
  execFileSync(
    'npx',
    ['wrangler', 'd1', 'execute', 'iwallet-memory', '--local', `--persist-to=${persist}`, '--file=./schema.sql'],
    { cwd: root, stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' } }
  );
  execFileSync(
    'npx',
    ['wrangler', 'd1', 'execute', 'iwallet-app-db', '--local', `--persist-to=${persist}`, '--file=./app-schema.sql'],
    { cwd: root, stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' } }
  );
  const proxy = await getPlatformProxy<Env>({ configPath: join(root, 'wrangler.jsonc'), persist: { path: join(persist, 'v3') } });
  const memory = new FakeVectorize(dimensions);
  const chat = new FakeVectorize(dimensions);
  const pending: Promise<unknown>[] = [];
  const env = {
    DB: proxy.env.DB,
    APP_DB: proxy.env.APP_DB,
    MEMORY_VECTORS: memory as unknown as VectorizeIndex,
    CHAT_VECTORS: chat as unknown as VectorizeIndex,
    MEMORY_API_TOKEN: 'test-token',
    EMBEDDING_DIMENSIONS: String(dimensions),
  } as Env;
  const ctx = {
    waitUntil: (p: Promise<unknown>) => void pending.push(p),
    passThroughOnException() {},
    props: {},
    async flush() {
      await Promise.allSettled(pending.splice(0));
    },
  } as unknown as TestHarness['ctx'];
  return { env, memory, chat, ctx, dispose: () => proxy.dispose() };
}

export function unit(dim: number, axis: number, secondary?: number, secondaryWeight = 0.5): number[] {
  const v = new Array<number>(dim).fill(0);
  v[axis % dim] = 1;
  if (secondary !== undefined) v[secondary % dim] = secondaryWeight;
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / n);
}
