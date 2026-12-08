import '../src/bootstrap-env.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const consolidatedMigrationPath = path.resolve(
  __dirname,
  '../supabase/migrations/20261208_zero_loss_full_migration_and_backfill.sql'
);

const REQUIRED_TABLES = [
  'vault_transactions',
  'user_kiosks',
  'nft_collections',
  'platform_nfts',
  'nft_marketplace_activity',
  'orchestrator_state_versions',
  'nft_mcp_idempotency',
  'prediction_markets',
  'prediction_positions',
  'autopilot_sessions',
  'autopilot_allocations',
  'autopilot_positions',
] as const;

function createSupabaseAdminClient() {
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY in backend/.env');
  }
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function verifyMigrationParity(): Promise<boolean> {
  const sb = createSupabaseAdminClient();
  let allOk = true;

  console.log('\n=== Checking Migrated Tables ===');
  for (const table of REQUIRED_TABLES) {
    const { count, error } = await sb.from(table).select('*', { count: 'exact' }).limit(1);
    if (error) {
      console.error(`  ❌ ${table.padEnd(30)} MISSING (${error.code}: ${error.message})`);
      allOk = false;
    } else {
      console.log(`  ✅ ${table.padEnd(30)} exists (${count ?? 0} rows)`);
    }
  }

  if (!allOk) {
    return false;
  }

  // Verify 100% customer NFT data parity against user_records.__iwallet_nft_studio_store__
  const { data: fbRow, error: fbErr } = await sb
    .from('user_records')
    .select('preferences_json')
    .eq('user_address', '__iwallet_nft_studio_store__')
    .maybeSingle();
  if (fbErr) {
    console.error(`  ❌ Failed to read fallback store: ${fbErr.message}`);
    return false;
  }

  const parsed =
    typeof fbRow?.preferences_json === 'string'
      ? JSON.parse(fbRow.preferences_json)
      : fbRow?.preferences_json || {};
  const fb = parsed.nftStudioFallback || {};
  const srcKiosks: any[] = Array.isArray(fb.kiosks) ? fb.kiosks : [];
  const srcCollections: any[] = Array.isArray(fb.collections) ? fb.collections : [];
  const srcNfts: any[] = Array.isArray(fb.nfts) ? fb.nfts : [];
  const srcActivity: any[] = Array.isArray(fb.activity) ? fb.activity : [];

  const [kRes, cRes, nRes, aRes, vRes, tRes] = await Promise.all([
    sb.from('user_kiosks').select('identity_id'),
    sb.from('nft_collections').select('collection_id'),
    sb.from('platform_nfts').select('nft_id'),
    sb.from('nft_marketplace_activity').select('*', { count: 'exact', head: true }),
    sb.from('vault_transactions').select('*', { count: 'exact', head: true }),
    sb.from('asset_transfers').select('id, direction, sender_address, recipient_address, policy_object_id, tx_digest'),
  ]);

  const dbKioskIds = new Set((kRes.data || []).map((r: any) => String(r.identity_id).toLowerCase()));
  const dbCollectionIds = new Set((cRes.data || []).map((r: any) => String(r.collection_id).toLowerCase()));
  const dbNftIds = new Set((nRes.data || []).map((r: any) => String(r.nft_id).toLowerCase()));

  const missingKiosks = srcKiosks.filter(
    (k) => k?.identity_id && !dbKioskIds.has(String(k.identity_id).trim().toLowerCase())
  );
  const missingCollections = srcCollections.filter(
    (c) => c?.collection_id && !dbCollectionIds.has(String(c.collection_id).trim().toLowerCase())
  );
  const missingNfts = srcNfts.filter(
    (n) => n?.nft_id && !dbNftIds.has(String(n.nft_id).trim().toLowerCase())
  );

  const uniqueTransferKeys = new Set<string>();
  for (const t of tRes.data || []) {
    const isSend = String(t.direction || '').toUpperCase() === 'SEND';
    const id = String(
      t.policy_object_id || (isSend ? t.sender_address : t.recipient_address) || ''
    )
      .trim()
      .toLowerCase();
    if (t.tx_digest && id) {
      uniqueTransferKeys.add(`${String(t.tx_digest).trim()}|${id}|${isSend ? 'send' : 'receive'}`);
    }
  }

  console.log('\n=== Customer Data Parity Verification ===');
  console.log(
    `  Kiosks:             ${dbKioskIds.size} in SQL / ${srcKiosks.length} in fallback (missing: ${missingKiosks.length})`
  );
  console.log(
    `  Collections:        ${dbCollectionIds.size} in SQL / ${srcCollections.length} in fallback (missing: ${missingCollections.length})`
  );
  console.log(
    `  Minted NFTs:        ${dbNftIds.size} in SQL / ${srcNfts.length} in fallback (missing: ${missingNfts.length})`
  );
  console.log(
    `  NFT Activity:       ${aRes.count ?? 0} in SQL / ${srcActivity.length} in fallback`
  );
  console.log(
    `  Vault Transactions: ${vRes.count ?? 0} in SQL / ${uniqueTransferKeys.size} unique from ${tRes.data?.length ?? 0} asset_transfers`
  );

  if (
    missingKiosks.length > 0 ||
    missingCollections.length > 0 ||
    missingNfts.length > 0 ||
    (aRes.count ?? 0) < srcActivity.length ||
    (vRes.count ?? 0) < uniqueTransferKeys.size
  ) {
    allOk = false;
  }

  if (allOk) {
    console.log('\n✅ ZERO DATA LOSS VERIFIED — all tables migrated and 100% of customer records preserved.');
  } else {
    console.error('\n❌ Parity check found missing rows. Run the backfill or inspect before proceeding.');
  }
  return allOk;
}

async function main() {
  const verifyOnly = process.argv.includes('--verify');
  if (verifyOnly) {
    const ok = await verifyMigrationParity();
    process.exit(ok ? 0 : 1);
  }

  const dbUrl = (process.env.SUPABASE_DB_URL || process.env.DATABASE_URL || '').trim();
  if (!dbUrl) {
    console.error(
      [
        'Missing SUPABASE_DB_URL or DATABASE_URL in backend/.env (cannot run DDL via REST key alone).',
        '',
        'Option 1 (Recommended — 1 click in Supabase Dashboard, zero data loss):',
        '  1. Open Supabase Dashboard -> SQL Editor -> New query',
        `  2. Paste and Run: ${consolidatedMigrationPath}`,
        '  3. Verify 100% row parity with: pnpm --dir backend run migrate:nft-kiosk -- --verify',
        '',
        'Option 2 (CLI):',
        '  Set SUPABASE_DB_URL="postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres"',
        '  and re-run: pnpm --dir backend run migrate:nft-kiosk',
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
    const sql = fs.readFileSync(consolidatedMigrationPath, 'utf8');
    const result = await client.query(sql);
    const lastRes = Array.isArray(result) ? result[result.length - 1] : result;
    console.log(`✅ Applied ${path.basename(consolidatedMigrationPath)}`);
    if (lastRes?.rows?.length) {
      console.table(lastRes.rows);
    }
  } finally {
    await client.end();
  }

  const ok = await verifyMigrationParity();
  process.exit(ok ? 0 : 1);
}

await main();
