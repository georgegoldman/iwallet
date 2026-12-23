# iwallet memory-worker (Cloudflare Worker + D1 + Vectorize)

Standalone microservice that stores **all iWallet relational tables**, **NFT artwork storage**, **agent memory**,
and the **chat search index** on Cloudflare D1 + Vectorize (with **$0 egress**). The NestJS backend (Railway) calls
it over HTTPS with a bearer token.

| Supabase (before) | Cloudflare (now) |
|---|---|
| `agent_user_facts` | D1 `iwallet-memory` (`DB`) `agent_user_facts` |
| `agent_semantic_memories` (+ `vector(1536)` HNSW) | D1 `iwallet-memory` (`DB`) + Vectorize `iwallet-memory-vectors` (512-d cosine) |
| RPC `match_agent_semantic_memories` | Vectorize top-50 → exact SQL blend ported to `src/scoring.ts` → D1 hydration |
| `chat_search_index` (`tsvector` + `pg_trgm` + `vector`) | D1 `iwallet-memory` (`DB`) + FTS5 trigram `chat_search_fts` + Vectorize `iwallet-chat-vectors` |
| All 21+ app tables (`iwallet_user_agents`, `user_records`, `protocol_objects`, `vault_transactions`, `nft_*`, `autopilot_*`, `chat_dag_*`, `user_sessions`, etc.) | D1 `iwallet-app-db` (`APP_DB`) via `/v1/db/query` and `/v1/db/rpc` (`app-schema.sql`) |
| Supabase Storage bucket `nft-artwork` | D1 chunked storage (or optional R2 `NFT_ARTWORK_R2`) via `/v1/storage/*` & public `GET /v1/storage/public/:bucket/*` |

## Tenancy

No Postgres RLS here, so isolation is explicit:

* Every request needs `Authorization: Bearer <MEMORY_API_TOKEN>` (constant-time compare, **fails closed** if the secret is unset, `401` otherwise — including `/v1/health`).
* Every D1 statement filters by `(agent_identity_id, user_key)` (memory) or `room_key` (chat). `chat_search_index` was always keyed by `room_key` in Postgres, so the room is its tenant.
* Vectorize namespace = first 32 hex chars of `SHA-256("<agent_identity_id>:<user_key>")` (memory) / `SHA-256(room_key)` (chat); ids/namespaces stay < 64 bytes. Memory vector id = D1 row id; chat vector id = first 32 hex of `SHA-256("chat_node:<node_id>")` (node ids are up to 96 chars).

## Vectors: 512 dimensions

`EMBEDDING_DIMENSIONS=512` (Matryoshka: `text-embedding-3-small` supports `dimensions`). Existing 1536-d vectors are *sliced to the first 512 floats and L2-normalized*, which is exactly what the API does server-side — no re-embedding. The Worker also truncates longer vectors it receives and rejects shorter ones. To keep 1536, change the `vars` entry in `wrangler.jsonc`, the `--dimensions` below, and the backend env **before** creating the indexes.

## Scoring (port of `match_agent_semantic_memories`)

```
similarity = cosine(query, vector)                         (>= threshold, default 0.25)
hybrid     = 0.78*similarity + 0.14*(clamp(importance,1,5)/5) + 0.08/(1 + age_seconds/604800)
order by hybrid desc  (tie-break added: created_at desc, id desc)   limit clamp(count, 1, 25)
```
Vectorize returns the 50 nearest neighbours (its max with `returnMetadata:"all"`), they are re-ranked with the blend, and full rows are hydrated from D1 (≤ 90 ids per statement; D1 allows 100 bound params). `memory_type` filtering uses a Vectorize metadata index (create it **before** inserting vectors, see below).

## Chat search

`q.length >= 3` → FTS5 trigram `MATCH` (`room_tag : "<tag>" AND {weight_a weight_b weight_c} : ("<q>" OR ("<w1>" AND "<w2>"…))`, embedded `"` doubled), joined to `chat_search_index` and scoped by `room_key`. `room_tag` is a per-room token indexed in FTS so the MATCH is narrowed to one room *inside* the index. Shorter queries use a scoped `LIKE`. Exact tx-digest/object-id prefix hits, facet filters (`transactions|transfers|swaps|launches|charts`), `before_clock` paging and the optional `CHAT_VECTORS` semantic blend (`3.0·exact + 2.2·fts + 1.1·trigram + 0.9·semantic`) match the Postgres RPC.

## Local development & verification

```bash
cd memory-worker
pnpm install
pnpm run typecheck
pnpm test                      # unit + D1/FTS5 integration (real local D1) + backend<->worker contract
pnpm run schema:local          # wrangler d1 execute iwallet-memory --local --file=./schema.sql
pnpm run explain               # EXPLAIN QUERY PLAN for every hot query via wrangler d1 execute --local
```
Vectorize has no local emulator; tests use an in-memory fake with the same namespace/topK/metadata rules.

---

## Remote provisioning (needs your approval — nothing here has been run)

```bash
cd memory-worker

# 1. D1 + schema  (copy the printed database_id into wrangler.jsonc -> d1_databases[0].database_id)
wrangler d1 create iwallet-memory
wrangler d1 execute iwallet-memory --remote --file=./schema.sql

# 2. Vectorize indexes (512 dims, cosine) + metadata index (must exist BEFORE vectors are inserted)
wrangler vectorize create iwallet-memory-vectors --dimensions=512 --metric=cosine
wrangler vectorize create iwallet-chat-vectors   --dimensions=512 --metric=cosine
wrangler vectorize create-metadata-index iwallet-memory-vectors --propertyName=memory_type --type=string

# 3. Secret + deploy
wrangler secret put MEMORY_API_TOKEN          # paste a long random value; reuse it as CF_MEMORY_API_TOKEN
wrangler deploy
```

### Backfill from Supabase (direct Postgres, read-only)

```bash
cd backend
SUPABASE_DB_URL='postgresql://postgres.<ref>:<pw>@aws-0-<region>.pooler.supabase.com:5432/postgres' \
  pnpm run migrate:cf-memory -- --counts-only        # row counts + Vectorize dimensions required
SUPABASE_DB_URL=... pnpm run migrate:cf-memory       # writes tmp/d1_*.sql, tmp/memories.ndjson, tmp/chats.ndjson (no remote calls)

cd ../memory-worker
wrangler d1 execute iwallet-memory --remote --file=../backend/tmp/d1_facts.sql
wrangler d1 execute iwallet-memory --remote --file=../backend/tmp/d1_memories.sql
wrangler d1 execute iwallet-memory --remote --file=../backend/tmp/d1_chats.sql
wrangler vectorize insert iwallet-memory-vectors --file=../backend/tmp/memories.ndjson
wrangler vectorize insert iwallet-chat-vectors   --file=../backend/tmp/chats.ndjson
wrangler d1 execute iwallet-memory --remote --command="INSERT INTO chat_search_fts(chat_search_fts) VALUES('optimize');"

cd ../backend && SUPABASE_DB_URL=... pnpm run migrate:cf-memory -- --verify   # PG counts vs remote D1 + `wrangler vectorize info`
```
Imports use `INSERT OR IGNORE` / `ON CONFLICT DO NOTHING`, so they are safe to re-run and never overwrite newer writes.

### Cut over the backend (Railway env)

```
CF_MEMORY_WORKER_URL=https://iwallet-memory-worker.<account>.workers.dev
CF_MEMORY_API_TOKEN=<same value as MEMORY_API_TOKEN>
EMBEDDING_DIMENSIONS=512
MEMORY_STORE_BACKEND=cloudflare        # optional: it is the default once CF_MEMORY_WORKER_URL is set
```
**Rollback:** `MEMORY_STORE_BACKEND=supabase` **and** `EMBEDDING_DIMENSIONS=1536` (the legacy columns are 1536-d; the backend refuses mismatched vectors with a clear error). Writes made while on Cloudflare are not copied back.

## Platform limits worth knowing

* Vectorize: 1,000 namespaces/index on Workers Free, 50,000 on Workers Paid; `topK` ≤ 50 with metadata; mutations are asynchronous (a just-written vector may take a few seconds to appear in queries).
* D1: 100 bound parameters and 100 KB per statement; `wrangler d1 export` does not support virtual (FTS5) tables.
* The Worker writes D1 first, then Vectorize; both operations are idempotent, so a retry repairs a vector that failed to land.
