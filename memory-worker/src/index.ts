import {
  chatCategoryCounts,
  chatIndexedCount,
  chatSchemaReady,
  findChatNodesByDigest,
  searchChat,
  updateChatEmbedding,
  upsertChatDocument,
} from './chat';
import {
  bindUnassignedMemories,
  deleteFact,
  deleteSemanticMemory,
  insertSemanticMemory,
  listFacts,
  listSemanticMemories,
  memorySchemaReady,
  purgeMemories,
  searchFactsKeyword,
  searchSemanticMemories,
  upsertFact,
} from './memory';
import { HttpError, type Env, type Json } from './types';
import { parseDimensions } from './vector';

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** Constant-time string compare (avoids leaking token prefix length via early exit). */
function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length);
  for (let i = 0; i < len; i += 1) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

/** Every request (including /v1/health) requires `Authorization: Bearer <MEMORY_API_TOKEN>`. */
export function isAuthorized(request: Request, env: Pick<Env, 'MEMORY_API_TOKEN'>): boolean {
  const expected = (env.MEMORY_API_TOKEN ?? '').trim();
  if (!expected) return false; // fail closed when the secret is not configured
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return false;
  return timingSafeEqual(match[1]!.trim(), expected);
}

type Handler = (env: Env, ctx: ExecutionContext, body: Json) => Promise<unknown>;

const routes: Record<string, Handler> = {
  'POST /v1/facts/upsert': (env, _c, b) => upsertFact(env, b),
  'POST /v1/facts/list': (env, _c, b) => listFacts(env, b),
  'POST /v1/facts/search': (env, _c, b) => searchFactsKeyword(env, b),
  'POST /v1/facts/delete': (env, _c, b) => deleteFact(env, b),
  'POST /v1/semantic/insert': (env, _c, b) => insertSemanticMemory(env, b),
  'POST /v1/semantic/search': (env, c, b) => searchSemanticMemories(env, c, b),
  'POST /v1/semantic/list': (env, _c, b) => listSemanticMemories(env, b),
  'POST /v1/semantic/delete': (env, _c, b) => deleteSemanticMemory(env, b),
  'POST /v1/memories/purge': (env, _c, b) => purgeMemories(env, b),
  'POST /v1/memories/bind-unassigned': (env, _c, b) => bindUnassignedMemories(env, b),
  'POST /v1/memories/schema-ready': (env) => memorySchemaReady(env),
  'POST /v1/chat/index/upsert': (env, _c, b) => upsertChatDocument(env, b),
  'POST /v1/chat/index/embedding': (env, _c, b) => updateChatEmbedding(env, b),
  'POST /v1/chat/index/search': (env, _c, b) => searchChat(env, b),
  'POST /v1/chat/index/counts': (env, _c, b) => chatCategoryCounts(env, b),
  'POST /v1/chat/index/indexed-count': (env, _c, b) => chatIndexedCount(env, b),
  'POST /v1/chat/index/find-by-digest': (env, _c, b) => findChatNodesByDigest(env, b),
  'POST /v1/chat/index/schema-ready': (env) => chatSchemaReady(env),
};

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (!isAuthorized(request, env)) {
      return json({ ok: false, error: 'unauthorized' }, 401);
    }
    const url = new URL(request.url);
    try {
      if (request.method === 'GET' && url.pathname === '/v1/health') {
        return json({
          ok: true,
          data: {
            service: 'iwallet-memory-worker',
            dimensions: parseDimensions(env.EMBEDDING_DIMENSIONS),
            chatVectors: Boolean(env.CHAT_VECTORS),
          },
        });
      }
      const handler = routes[`${request.method} ${url.pathname}`];
      if (!handler) return json({ ok: false, error: 'not_found' }, 404);

      let body: Json = {};
      const text = await request.text();
      if (text) {
        try {
          const parsed = JSON.parse(text);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new HttpError(400, 'body must be a JSON object');
          }
          body = parsed as Json;
        } catch (err) {
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, 'invalid JSON body');
        }
      }
      return json({ ok: true, data: await handler(env, ctx, body) });
    } catch (err) {
      if (err instanceof HttpError) return json({ ok: false, error: err.message }, err.status);
      console.error('memory-worker error', err instanceof Error ? err.stack || err.message : err);
      return json({ ok: false, error: err instanceof Error ? err.message : 'internal_error' }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
