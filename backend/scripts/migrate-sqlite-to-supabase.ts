/**
 * One-off: copies the legacy SQLite file (test.db) into Supabase.
 *
 *   pnpm migrate:sqlite            # copy tables that are still empty in Supabase
 *   pnpm migrate:sqlite -- --force # append even when the Supabase table already has rows
 *
 * Prereq: run supabase/schema.sql in the Supabase SQL editor and set SUPABASE_* in .env.
 * Rows are inserted in ascending id order so Supabase identity ids keep the same relative ordering.
 */
import 'dotenv/config';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sb } from '../src/supabase.js';

const SQLITE_PATH = process.env.IWALLET_DB_PATH || path.resolve(process.cwd(), 'test.db');
const force = process.argv.includes('--force');
const lite = new DatabaseSync(SQLITE_PATH, { readOnly: true });
console.log(`Source: ${SQLITE_PATH}`);

type Row = Record<string, any>;

// SQLite CURRENT_TIMESTAMP is "YYYY-MM-DD HH:MM:SS" in UTC
const toIso = (v: unknown) =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v) ? `${v.replace(' ', 'T')}Z` : v;

function readTable(table: string): Row[] {
  try {
    return lite.prepare(`SELECT * FROM ${table} ORDER BY ${table === 'protocol_objects' ? 'key' : ['user_balances','user_records'].includes(table) ? 'rowid' : 'id'} ASC`).all() as Row[];
  } catch (err) {
    console.log(`  (skipping ${table}: ${err instanceof Error ? err.message : err})`);
    return [];
  }
}

// Legacy cleanup the old SQLite startup used to apply to SuiNS names
const isLegacyName = (n: unknown) => typeof n === 'string' && n !== '' && !n.endsWith('.iwallet.sui');
function cleanZk(r: Row): Row {
  const out = { ...r };
  if (isLegacyName(out.zklogin_suins_name) || String(out.zklogin_suins_name || '').includes('-zk-') || isLegacyName(out.iwallet_suins_name)) {
    out.zklogin_suins_name = null;
    out.zklogin_suins_subname = null;
    out.iwallet_suins_name = null;
  }
  if (out.zklogin_suins_nft_id === '0x305b525ac12261fc4aa01644a9e0176f746fbcef48dad99fa7cf0e8bae41d9fa') {
    out.zklogin_suins_nft_id = '0xfe03137fa6c9a3c4353dfb40f4cd4289136d9c42fba57e7b5a16dd1abe60dd2d';
  }
  return out;
}
function cleanAgent(r: Row): Row {
  const out = { ...r };
  if (isLegacyName(out.suins_name) || isLegacyName(out.zklogin_suins_name)) {
    out.suins_name = null;
    out.zklogin_suins_name = null;
  }
  return out;
}

const TABLES: Array<{ name: string; conflict?: string; identity: boolean; map?: (r: Row) => Row }> = [
  { name: 'protocol_objects', conflict: 'key', identity: false },
  { name: 'user_policies', identity: true },
  { name: 'launched_tokens', identity: true },
  { name: 'token_trades', identity: true },
  { name: 'asset_transfers', identity: true },
  { name: 'iwallet_user_agents', identity: true, map: cleanAgent },
  { name: 'zklogin_accounts', identity: true, map: cleanZk },
  { name: 'user_balances', conflict: 'address', identity: false },
  { name: 'user_records', conflict: 'user_address', identity: false },
];

for (const t of TABLES) {
  const rows = readTable(t.name);
  const { count } = await sb.from(t.name).select('*', { count: 'exact', head: true });
  if (!rows.length) {
    console.log(`${t.name}: nothing to copy`);
    continue;
  }
  if (!force && !t.conflict && (count ?? 0) > 0) {
    console.log(`${t.name}: Supabase already has ${count} rows, skipping (use --force to append)`);
    continue;
  }
  const prepared = rows.map((r) => {
    const o: Row = {};
    for (const [k, v] of Object.entries(t.map ? t.map(r) : r)) {
      if (t.identity && k === 'id') continue; // GENERATED ALWAYS identity
      o[k] = k.endsWith('_at') ? toIso(v) : v;
    }
    return o;
  });
  let done = 0;
  for (let i = 0; i < prepared.length; i += 200) {
    const chunk = prepared.slice(i, i + 200);
    const q = t.conflict
      ? sb.from(t.name).upsert(chunk, { onConflict: t.conflict })
      : sb.from(t.name).insert(chunk);
    const { error } = await q;
    if (error) throw new Error(`${t.name}: ${error.message}`);
    done += chunk.length;
  }
  console.log(`${t.name}: copied ${done}/${rows.length} rows`);
}
console.log('Done.');
