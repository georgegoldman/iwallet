import '../src/bootstrap-env.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationPaths = [
  path.resolve(__dirname, '../supabase/migrations/20261202_nft_kiosk_studio.sql'),
  path.resolve(__dirname, '../supabase/migrations/20261203_orchestrator_state_and_templates.sql'),
];

async function main() {
  const dbUrl = (process.env.SUPABASE_DB_URL || process.env.DATABASE_URL || '').trim();
  if (!dbUrl) {
    console.error(
      [
        'Missing SUPABASE_DB_URL or DATABASE_URL in backend/.env.',
        'Paste these migration files directly into Supabase Dashboard -> SQL Editor and click Run:',
        ...migrationPaths.map((p) => `  - ${p}`),
      ].join('\n')
    );
    process.exit(1);
  }

  const client = new pg.Client({
    connectionString: dbUrl,
    ssl:
      dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1')
        ? false
        : { rejectUnauthorized: false },
  });

  await client.connect();
  try {
    for (const mp of migrationPaths) {
      const sql = fs.readFileSync(mp, 'utf8');
      await client.query(sql);
      console.log(`✅ Applied ${path.basename(mp)}`);
    }
  } finally {
    await client.end();
  }
}

await main();
