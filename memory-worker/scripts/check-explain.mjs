// Runs scripts/explain-plans.sql through `wrangler d1 execute --local` and fails on any full table scan
// of agent_user_facts / agent_semantic_memories / chat_search_index (FTS virtual-table MATCH scans are expected).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const persist = mkdtempSync(join(tmpdir(), 'mw-explain-'));
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' };
const run = (file, json = false) =>
  execFileSync(
    'npx',
    ['wrangler', 'd1', 'execute', 'iwallet-memory', '--local', `--persist-to=${persist}`, `--file=${file}`, ...(json ? ['--json'] : [])],
    { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );

run('./schema.sql');
const sql = readFileSync('./scripts/explain-plans.sql', 'utf8');
const queries = sql.split('\n').filter((l) => l.startsWith('EXPLAIN QUERY PLAN'));
// one execute per statement so each plan is attributable
let failures = 0;
for (const q of queries) {
  const tmp = join(persist, 'q.sql');
  writeFileSync(tmp, q + '\n');
  const out = JSON.parse(run(tmp, true));
  const details = out.flatMap((r) => r.results.map((x) => x.detail));
  const scan = details.filter((d) => /^SCAN (agent_user_facts|agent_semantic_memories|chat_search_index|i)\b/.test(d) && !/VIRTUAL TABLE/.test(d));
  const hasSearch = details.some((d) => /SEARCH/.test(d));
  const isInsert = /^EXPLAIN QUERY PLAN INSERT/.test(q); // INSERT ... ON CONFLICT plans are index-driven by the constraint and print no rows
  const ok = scan.length === 0 && (hasSearch || isInsert);
  if (!ok) failures += 1;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${q.slice(19, 130).replace(/\s+/g, ' ')}...\n       ${details.join('\n       ')}`);
}
console.log(failures ? `\n${failures} query plan(s) contain a full table SCAN` : `\nAll ${queries.length} hot queries use SEARCH ... USING INDEX`);
process.exit(failures ? 1 : 0);
