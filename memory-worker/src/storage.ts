import { getAppDb } from './app-db';
import { HttpError, type Env, type Json } from './types';

const STORAGE_CHUNK_B64_CHARS = 180_000;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

function cleanBucket(raw: unknown): string {
  const b = String(raw ?? '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(b)) {
    throw new HttpError(400, 'invalid storage bucket name');
  }
  return b;
}

function cleanObjectPath(raw: unknown): string {
  const p = String(raw ?? '')
    .trim()
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/');
  if (!p || p.length > 512 || p.includes('..')) {
    throw new HttpError(400, 'invalid storage object path');
  }
  return p;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export async function getStorageBucket(env: Env, body: Json): Promise<{ name: string; public: boolean } | null> {
  const bucket = cleanBucket(body.bucket);
  const db = getAppDb(env);
  const row = await db
    .prepare('SELECT name, is_public FROM storage_buckets WHERE name = ?')
    .bind(bucket)
    .first<{ name: string; is_public: number }>();
  if (!row) return null;
  return { name: row.name, public: Boolean(row.is_public) };
}

export async function upsertStorageBucket(
  env: Env,
  body: Json
): Promise<{ name: string; public: boolean }> {
  const bucket = cleanBucket(body.bucket);
  const isPublic = body.public !== false;
  const db = getAppDb(env);
  await db
    .prepare(
      'INSERT INTO storage_buckets (name, is_public, created_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET is_public = excluded.is_public'
    )
    .bind(bucket, isPublic ? 1 : 0, new Date().toISOString())
    .run();
  return { name: bucket, public: isPublic };
}

export async function uploadStorageObject(
  env: Env,
  body: Json
): Promise<{ bucket: string; path: string; sizeBytes: number; provider: 'r2' | 'd1' }> {
  const bucket = cleanBucket(body.bucket);
  const objectPath = cleanObjectPath(body.path);
  const contentType = String(body.contentType ?? 'application/octet-stream').trim() || 'application/octet-stream';
  const cacheControl = String(body.cacheControl ?? 'public, max-age=31536000, immutable').trim();
  const upsert = Boolean(body.upsert);
  const dataBase64 = String(body.dataBase64 ?? '').replace(/\s+/g, '');
  if (!dataBase64) throw new HttpError(400, 'dataBase64 is required');

  const estimatedBytes = Math.floor((dataBase64.length * 3) / 4);
  if (estimatedBytes > MAX_UPLOAD_BYTES) {
    throw new HttpError(413, `object exceeds ${MAX_UPLOAD_BYTES} byte limit`);
  }

  const db = getAppDb(env);
  const nowIso = new Date().toISOString();

  // Ensure bucket exists (defaults to public)
  await db
    .prepare('INSERT INTO storage_buckets (name, is_public, created_at) VALUES (?, 1, ?) ON CONFLICT(name) DO NOTHING')
    .bind(bucket, nowIso)
    .run();

  // Optional R2 fast path if R2 is enabled and bound
  if (env.NFT_ARTWORK_R2) {
    const bytes = base64ToBytes(dataBase64);
    const key = `${bucket}/${objectPath}`;
    if (!upsert) {
      const head = await env.NFT_ARTWORK_R2.head(key);
      if (head) throw new HttpError(409, 'The resource already exists');
    }
    await env.NFT_ARTWORK_R2.put(key, bytes, {
      httpMetadata: { contentType, cacheControl },
    });
    return { bucket, path: objectPath, sizeBytes: bytes.byteLength, provider: 'r2' };
  }

  if (!upsert) {
    const existing = await db
      .prepare('SELECT 1 AS ok FROM storage_objects WHERE bucket = ? AND object_path = ?')
      .bind(bucket, objectPath)
      .first<{ ok: number }>();
    if (existing) throw new HttpError(409, 'The resource already exists');
  }

  const bytes = base64ToBytes(dataBase64);
  const chunks: string[] = [];
  for (let i = 0; i < dataBase64.length; i += STORAGE_CHUNK_B64_CHARS) {
    chunks.push(dataBase64.slice(i, i + STORAGE_CHUNK_B64_CHARS));
  }

  const stmts: D1PreparedStatement[] = [
    db.prepare('DELETE FROM storage_object_chunks WHERE bucket = ? AND object_path = ?').bind(bucket, objectPath),
    db
      .prepare(
        `INSERT INTO storage_objects (bucket, object_path, content_type, size_bytes, chunk_count, cache_control, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(bucket, object_path) DO UPDATE SET
           content_type = excluded.content_type,
           size_bytes = excluded.size_bytes,
           chunk_count = excluded.chunk_count,
           cache_control = excluded.cache_control,
           updated_at = excluded.updated_at`
      )
      .bind(bucket, objectPath, contentType, bytes.byteLength, chunks.length, cacheControl, nowIso, nowIso),
  ];

  for (let i = 0; i < chunks.length; i += 1) {
    stmts.push(
      db
        .prepare(
          'INSERT INTO storage_object_chunks (bucket, object_path, chunk_index, chunk_b64) VALUES (?, ?, ?, ?)'
        )
        .bind(bucket, objectPath, i, chunks[i]!)
    );
  }

  await db.batch(stmts);
  return { bucket, path: objectPath, sizeBytes: bytes.byteLength, provider: 'd1' };
}

/**
 * Public unauthenticated GET handler for objects in public buckets (`GET /v1/storage/public/:bucket/*`).
 * Served from Cloudflare with $0 egress and immutable caching.
 */
export async function servePublicStorageObject(
  env: Env,
  rawBucket: string,
  rawObjectPath: string
): Promise<Response> {
  let bucket: string;
  let objectPath: string;
  try {
    bucket = cleanBucket(decodeURIComponent(rawBucket));
    objectPath = cleanObjectPath(
      rawObjectPath
        .split('/')
        .map((seg) => decodeURIComponent(seg))
        .join('/')
    );
  } catch {
    return new Response('Invalid path', { status: 400 });
  }

  const db = getAppDb(env);
  const bucketRow = await db
    .prepare('SELECT is_public FROM storage_buckets WHERE name = ?')
    .bind(bucket)
    .first<{ is_public: number }>();

  if (!bucketRow || !bucketRow.is_public) {
    return new Response('Not found', { status: 404 });
  }

  if (env.NFT_ARTWORK_R2) {
    const obj = await env.NFT_ARTWORK_R2.get(`${bucket}/${objectPath}`);
    if (obj) {
      const ct = obj.httpMetadata?.contentType || 'application/octet-stream';
      const headers = new Headers({
        'content-type': ct,
        'cache-control': obj.httpMetadata?.cacheControl || 'public, max-age=31536000, immutable',
        'cross-origin-resource-policy': 'cross-origin',
      });
      if (ct === 'image/svg+xml') {
        headers.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
      }
      return new Response(obj.body, { status: 200, headers });
    }
  }

  const meta = await db
    .prepare('SELECT content_type, cache_control FROM storage_objects WHERE bucket = ? AND object_path = ?')
    .bind(bucket, objectPath)
    .first<{ content_type: string; cache_control: string }>();
  if (!meta) return new Response('Not found', { status: 404 });

  const chunksRes = await db
    .prepare(
      'SELECT chunk_b64 FROM storage_object_chunks WHERE bucket = ? AND object_path = ? ORDER BY chunk_index ASC'
    )
    .bind(bucket, objectPath)
    .all<{ chunk_b64: string }>();

  const fullB64 = (chunksRes.results ?? []).map((r) => r.chunk_b64).join('');
  const bytes = base64ToBytes(fullB64);

  const headers = new Headers({
    'content-type': meta.content_type || 'application/octet-stream',
    'cache-control': meta.cache_control || 'public, max-age=31536000, immutable',
    'cross-origin-resource-policy': 'cross-origin',
  });
  if (meta.content_type === 'image/svg+xml') {
    headers.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  }
  return new Response(bytes, { status: 200, headers });
}
