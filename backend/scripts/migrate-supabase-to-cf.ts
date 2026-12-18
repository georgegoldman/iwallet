/**
 * Backfill Supabase Postgres -> Cloudflare D1 + Vectorize (memory-worker).
 *
 * Reads DIRECTLY from the Supabase session pooler (`SUPABASE_DB_URL`, via `pg`) — never the REST API, which
 * can return HTTP 402 under quota restriction. READ-ONLY against Postgres; writes only local files in ./tmp.
 *
 *   pnpm run migrate:cf-memory                 # print counts + dimension plan, then generate tmp/*.sql, tmp/*.ndjson
 *   pnpm run migrate:cf-memory -- --counts-only
 *   pnpm run migrate:cf-memory -- --verify     # compare source counts vs REMOTE D1 + `wrangler vectorize info`
 *
 * Flags: --out=tmp --batch=500 --d1=iwallet-memory --memory-index=iwallet-memory-vectors
 *        --chat-index=iwallet-chat-vectors --dimensions=512
 * Env:   SUPABASE_DB_URL (required), EMBEDDING_DIMENSIONS (default 512, <= 1536)
 */
import '../src/bootstrap-env.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import {
  chatInsertSql,
  chatVectorLine,
  dimensionReport,
  factInsertSql,
  memoryInsertSql,
  memoryVectorLine,
  type PgRow,
  type SourceCounts,
} from './lib/cf-migration-format.ts';

const argv = process.argv.slice(2);
const flag = (name: string, fallback = ''): string => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : 'true';
};

const OUT_DIR = path.resolve(flag('out', 'tmp'));
const BATCH = Math.max(50, Math.min(2000, Number(flag('batch', '500')) || 500));
const D1_NAME = flag('d1', 'iwallet-memory');
const MEMORY_INDEX = flag('memory-index', 'iwallet-memory-vectors');
const CHAT_INDEX = flag('chat-index', 'iwallet-chat-vectors');
const DIMS = Math.min(1536, Math.max(1, Number(flag('dimensions', process.env.EMBEDDING_DIMENSIONS || '512')) || 512));

async function connect(): Promise<pg.Client> {
  const dbUrl = (process.env.SUPABASE_DB_URL || '').trim();
  if (!dbUrl) {
    console.error(
      'Missing SUPABASE_DB_URL (Supabase -> Project Settings -> Database -> Session pooler connection string).'
    );
    process.exit(1);
  }
  const client = new pg.Client({
    connectionString: dbUrl,
    ssl: dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1') ? false : { rejectUnauthorized: false },
  });
  await client.connect();
  await client.query('SET default_transaction_read_only = on');
  return client;
}

async function tableExists(client: pg.Client, table: string): Promise<boolean> {
  const r = await client.query('SELECT to_regclass($1) IS NOT NULL AS ok', [`public.${table}`]);
  return Boolean(r.rows[0]?.ok);
}

async function count(client: pg.Client, sql: string, table: string): Promise<number> {
  if (!(await tableExists(client, table))) return 0;
  return Number((await client.query(sql)).rows[0]?.c ?? 0);
}

async function sourceCounts(client: pg.Client): Promise<SourceCounts> {
  return {
    facts: await count(client, 'SELECT COUNT(*)::bigint AS c FROM agent_user_facts', 'agent_user_facts'),
    memories: await count(client, 'SELECT COUNT(*)::bigint AS c FROM agent_semantic_memories', 'agent_semantic_memories'),
    memoriesWithEmbedding: await count(client, 'SELECT COUNT(*)::bigint AS c FROM agent_semantic_memories WHERE embedding IS NOT NULL', 'agent_semantic_memories'),
    chat: await count(client, 'SELECT COUNT(*)::bigint AS c FROM chat_search_index', 'chat_search_index'),
    chatWithEmbedding: await count(client, 'SELECT COUNT(*)::bigint AS c FROM chat_search_index WHERE embedding IS NOT NULL', 'chat_search_index'),
  };
}

function printCounts(c: SourceCounts): void {
  const d = dimensionReport(c, DIMS);
  const fmt = (n: number) => n.toLocaleString('en-US');
  console.log('\n=== Source row counts (Supabase Postgres) ===');
  console.table({
    agent_user_facts: { rows: fmt(c.facts), vectors: '-' },
    agent_semantic_memories: { rows: fmt(c.memories), vectors: fmt(c.memoriesWithEmbedding) },
    chat_search_index: { rows: fmt(c.chat), vectors: fmt(c.chatWithEmbedding) },
  });
  console.log(`=== Vectorize dimensions required (vectors x EMBEDDING_DIMENSIONS=${DIMS}) ===`);
  console.table({
    [MEMORY_INDEX]: { vectors: fmt(d.memoryVectors), dimensions: fmt(d.memoryDimensions) },
    [CHAT_INDEX]: { vectors: fmt(d.chatVectors), dimensions: fmt(d.chatDimensions) },
    TOTAL: { vectors: fmt(d.memoryVectors + d.chatVectors), dimensions: fmt(d.totalDimensions) },
  });
  console.log(`(for comparison at full 1536 dims: ${fmt(d.totalDimensionsAt1536)} stored dimensions)`);
  console.log(
    'Compare TOTAL dimensions with your plan\'s Vectorize "stored dimensions" allowance (Workers Free vs Workers Paid $5/mo) ' +
      'on https://developers.cloudflare.com/vectorize/platform/pricing/ BEFORE pushing to remote.\n'
  );
}

/** Backpressure-aware line writer. */
class LineFile {
  private readonly stream: fs.WriteStream;
  lines = 0;
  constructor(readonly file: string) {
    this.stream = fs.createWriteStream(file, { encoding: 'utf8' });
  }
  async write(line: string): Promise<void> {
    this.lines += 1;
    if (!this.stream.write(line + '\n')) await new Promise<void>((r) => this.stream.once('drain', () => r()));
  }
  async close(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.stream.end(() => resolve());
      this.stream.on('error', reject);
    });
  }
}

/** Keyset-paginated stream (stable under concurrent writes, no server-side cursor needed). */
async function* stream(client: pg.Client, sql: string, key: string, keyIsText = false): AsyncGenerator<PgRow[]> {
  let last: string | number | null = null;
  for (;;) {
    const res: pg.QueryResult<PgRow> = await client.query(sql.replace('/*AFTER*/', last === null ? '' : `AND ${key} > $1`), last === null ? [] : [last]);
    if (res.rows.length === 0) return;
    yield res.rows;
    const tail: PgRow = res.rows[res.rows.length - 1]!;
    last = keyIsText ? String(tail[key]) : Number(tail[key]);
    if (res.rows.length < BATCH) return;
  }
}

async function generate(client: pg.Client): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const facts = new LineFile(path.join(OUT_DIR, 'd1_facts.sql'));
  const mems = new LineFile(path.join(OUT_DIR, 'd1_memories.sql'));
  const chats = new LineFile(path.join(OUT_DIR, 'd1_chats.sql'));
  const memVec = new LineFile(path.join(OUT_DIR, 'memories.ndjson'));
  const chatVec = new LineFile(path.join(OUT_DIR, 'chats.ndjson'));
  let skippedShort = 0;

  if (await tableExists(client, 'agent_user_facts')) {
    for await (const rows of stream(client, `SELECT * FROM agent_user_facts WHERE true /*AFTER*/ ORDER BY id ASC LIMIT ${BATCH}`, 'id')) {
      for (const r of rows) await facts.write(factInsertSql(r));
    }
  }

  if (await tableExists(client, 'agent_semantic_memories')) {
    for await (const rows of stream(
      client,
      `SELECT id, agent_identity_id, user_key, user_address, user_gmail, memory_type, content, summary, tags, importance,
              content_hash, access_count, last_accessed_at, metadata_json, created_at, embedding::text AS embedding_text
         FROM agent_semantic_memories WHERE true /*AFTER*/ ORDER BY id ASC LIMIT ${BATCH}`,
      'id'
    )) {
      for (const r of rows) {
        await mems.write(memoryInsertSql(r));
        const line = await memoryVectorLine(r, DIMS);
        if (line) await memVec.write(line);
        else skippedShort += 1;
      }
    }
  }

  if (await tableExists(client, 'chat_search_index')) {
    for await (const rows of stream(
      client,
      `SELECT node_id, room_key, role, node_kind, lamport_clock, created_at_ms, display_timestamp, content_text,
              causal_context_text, has_transaction, has_chart, tx_types, tx_digests, object_ids, assets, counterparties,
              receipt_summary_json, parent_ids, trigram_text, indexed_at, embedding::text AS embedding_text
         FROM chat_search_index WHERE true /*AFTER*/ ORDER BY node_id ASC LIMIT ${BATCH}`,
      'node_id',
      true
    )) {
      for (const r of rows) {
        await chats.write(await chatInsertSql(r));
        const line = await chatVectorLine(r, DIMS);
        if (line) await chatVec.write(line);
      }
    }
  }

  await Promise.all([facts.close(), mems.close(), chats.close(), memVec.close(), chatVec.close()]);
  console.log('=== Generated (nothing has been sent to Cloudflare) ===');
  console.table({
    [facts.file]: { lines: facts.lines },
    [mems.file]: { lines: mems.lines },
    [chats.file]: { lines: chats.lines },
    [memVec.file]: { lines: memVec.lines },
    [chatVec.file]: { lines: chatVec.lines },
  });
  if (skippedShort) console.warn(`Skipped ${skippedShort} memory vectors with fewer than ${DIMS} dimensions.`);
  console.log(`
Remote import commands (run AFTER approval; see memory-worker/README.md):
  wrangler d1 execute ${D1_NAME} --remote --file=${path.relative(process.cwd(), facts.file)}
  wrangler d1 execute ${D1_NAME} --remote --file=${path.relative(process.cwd(), mems.file)}
  wrangler d1 execute ${D1_NAME} --remote --file=${path.relative(process.cwd(), chats.file)}
  wrangler vectorize insert ${MEMORY_INDEX} --file=${path.relative(process.cwd(), memVec.file)}
  wrangler vectorize insert ${CHAT_INDEX} --file=${path.relative(process.cwd(), chatVec.file)}
  wrangler d1 execute ${D1_NAME} --remote --command="INSERT INTO chat_search_fts(chat_search_fts) VALUES('optimize');"
`);
}

function wrangler(args: string[]): string {
  return execFileSync('npx', ['wrangler', ...args], {
    cwd: path.resolve(import.meta.dirname, '../../memory-worker'),
    encoding: 'utf8',
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
    maxBuffer: 64 * 1024 * 1024,
  });
}

function lastJson(text: string): any {
  const start = text.search(/[\[{]/);
  return start >= 0 ? JSON.parse(text.slice(start)) : null;
}

function vectorCount(info: any): number | null {
  const v = info?.vectorCount ?? info?.vectorsCount ?? info?.vectors_count ?? info?.processedUpToMutation;
  return typeof v === 'number' ? v : null;
}

/** Compares Postgres counts with REMOTE D1 counts and `wrangler vectorize info` (read-only remote calls). */
async function verify(c: SourceCounts): Promise<boolean> {
  const out = lastJson(
    wrangler([
      'd1', 'execute', D1_NAME, '--remote', '--json', '--command',
      'SELECT (SELECT COUNT(*) FROM agent_user_facts) AS facts, (SELECT COUNT(*) FROM agent_semantic_memories) AS memories, (SELECT COUNT(*) FROM chat_search_index) AS chat, (SELECT COUNT(*) FROM chat_search_fts_docsize) AS fts_docs',
    ])
  );
  const d1 = out?.[0]?.results?.[0] ?? {};
  const memInfo = lastJson(wrangler(['vectorize', 'info', MEMORY_INDEX, '--json']));
  const chatInfo = lastJson(wrangler(['vectorize', 'info', CHAT_INDEX, '--json']));
  const rows = [
    { check: 'agent_user_facts rows', source: c.facts, remote: Number(d1.facts ?? -1) },
    { check: 'agent_semantic_memories rows', source: c.memories, remote: Number(d1.memories ?? -1) },
    { check: 'chat_search_index rows', source: c.chat, remote: Number(d1.chat ?? -1) },
    { check: 'chat_search_fts docs (== chat rows)', source: c.chat, remote: Number(d1.fts_docs ?? -1) },
    { check: `${MEMORY_INDEX} vectors`, source: c.memoriesWithEmbedding, remote: vectorCount(memInfo) ?? -1 },
    { check: `${CHAT_INDEX} vectors`, source: c.chatWithEmbedding, remote: vectorCount(chatInfo) ?? -1 },
  ].map((r) => ({ ...r, ok: r.source === r.remote }));
  console.table(rows);
  const dimsOk = [memInfo, chatInfo].every((i) => !i?.dimensions || Number(i.dimensions) === DIMS);
  if (!dimsOk) console.error(`Vectorize index dimensions differ from EMBEDDING_DIMENSIONS=${DIMS}`);
  console.log('Note: Vectorize counts are eventually consistent (mutations apply asynchronously); re-run after a minute if short.');
  return rows.every((r) => r.ok) && dimsOk;
}

async function main(): Promise<void> {
  const client = await connect();
  try {
    const counts = await sourceCounts(client);
    printCounts(counts);
    if (flag('counts-only')) return;
    if (flag('verify')) {
      process.exitCode = (await verify(counts)) ? 0 : 1;
      return;
    }
    await generate(client);
  } finally {
    await client.end();
  }
}

await main();
