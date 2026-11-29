import '../src/bootstrap-env.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationPath = path.resolve(
  __dirname,
  '../supabase/migrations/20261129_chat_dag_search_pipeline.sql'
);

async function main() {
  const dbUrl = (process.env.SUPABASE_DB_URL || process.env.DATABASE_URL || '').trim();
  if (!dbUrl) {
    console.error(
      [
        'Missing SUPABASE_DB_URL or DATABASE_URL in backend/.env.',
        'Either set SUPABASE_DB_URL="postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres"',
        `or paste ${migrationPath} directly into Supabase Dashboard -> SQL Editor and click Run.`,
      ].join('\n')
    );
    process.exit(1);
  }

  const sql = fs.readFileSync(migrationPath, 'utf8');
  const client = new pg.Client({
    connectionString: dbUrl,
    ssl:
      dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1')
        ? false
        : { rejectUnauthorized: false },
  });

  await client.connect();
  try {
    await client.query(sql);
    console.log(
      '✅ Applied 20261129_chat_dag_search_pipeline.sql (chat_dag_nodes + chat_dag_edges + chat_ingest_queue + chat_search_index)!'
    );
  } finally {
    await client.end();
  }
}

await main();
