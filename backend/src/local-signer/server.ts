import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeIntentHash, generateGroth16Proof } from '../zk/prover.js';
import {
  decodeMachineSecretInput,
  getMachineVaultDir,
  listMachineVaultEntries,
  loadSecretFromMachineVault,
  normalizeCommitmentHex,
  saveSecretToMachineVault,
} from './vault-store.js';
import {
  deleteMachineChatDagSnapshot,
  getMachineChatDagDir,
  loadMachineChatDagSnapshot,
  upsertMachineChatDagSnapshot,
} from './chat-dag-store.js';

export const DEFAULT_LOCAL_SIGNER_PORT = 4789;
export const LOCAL_SIGNER_HOST = '127.0.0.1';
const MAX_BODY_BYTES = 128 * 1024;
const MAX_CHAT_DAG_BODY_BYTES = 8 * 1024 * 1024;

export const DEFAULT_ALLOWED_SIGNER_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'https://iwallet.finance',
  'https://www.iwallet.finance',
  'https://app.iwallet.finance',
  'https://iwalletfi.vercel.app',
  'https://paywithiwallet.vercel.app',
  'https://iwalet.vercel.app',
];

export function resolveAllowedSignerOrigins(override?: string[]): Set<string> {
  if (override && override.length > 0) {
    return new Set(override.map((o) => o.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean));
  }
  const extra = (process.env.IWALLET_LOCAL_SIGNER_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, '').toLowerCase())
    .filter(Boolean);
  return new Set([
    ...DEFAULT_ALLOWED_SIGNER_ORIGINS.map((o) => o.toLowerCase()),
    ...extra,
  ]);
}

function sendJson(res: ServerResponse, statusCode: number, body: Record<string, unknown>): void {
  const payload = JSON.stringify(body);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(payload);
}

async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number = MAX_BODY_BYTES
): Promise<Record<string, any>> {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    throw new Error('INVALID_CONTENT_TYPE: Expected application/json.');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error(`PAYLOAD_TOO_LARGE: Request body exceeds ${Math.round(maxBytes / 1024)} KB limit.`);
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('INVALID_JSON: Expected a JSON object.');
  }
  return parsed as Record<string, any>;
}

export interface CreateLocalSignerOptions {
  vaultDir?: string;
  allowedOrigins?: string[];
}

export function createLocalSignerServer(options?: CreateLocalSignerOptions): http.Server {
  const vaultDir = getMachineVaultDir(options?.vaultDir);
  const allowedOrigins = resolveAllowedSignerOrigins(options?.allowedOrigins);

  return http.createServer(async (req, res) => {
    try {
      const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
      if (originHeader) {
        const normalizedOrigin = originHeader.replace(/\/+$/, '').toLowerCase();
        if (!allowedOrigins.has(normalizedOrigin)) {
          sendJson(res, 403, {
            ok: false,
            error: `ORIGIN_NOT_ALLOWED: Origin "${originHeader}" is not allowed to access iwallet-local-signer.`,
          });
          return;
        }
        res.setHeader('Access-Control-Allow-Origin', originHeader);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
      }

      if (req.method === 'OPTIONS') {
        res.statusCode = 204;
        res.end();
        return;
      }

      const url = new URL(req.url || '/', `http://${LOCAL_SIGNER_HOST}`);
      const pathname = url.pathname;

      if (req.method === 'GET' && pathname === '/health') {
        const entries = await listMachineVaultEntries(vaultDir);
        sendJson(res, 200, {
          ok: true,
          service: 'iwallet-local-signer',
          host: LOCAL_SIGNER_HOST,
          vaultDir,
          chatDagDir: getMachineChatDagDir(vaultDir),
          keyCount: entries.length,
          commitments: entries.map((e) => e.identityHashHex),
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/keys/status') {
        const requestedHash = normalizeCommitmentHex(url.searchParams.get('identityHashHex'));
        const entries = await listMachineVaultEntries(vaultDir);
        const storedCommitments = entries.map((e) => e.identityHashHex);
        const matched = requestedHash
          ? entries.find((e) => e.identityHashHex === requestedHash) || null
          : null;
        sendJson(res, 200, {
          ok: true,
          available: requestedHash ? Boolean(matched) : entries.length > 0,
          vaultDir,
          matchedCommitment: matched?.identityHashHex || null,
          keyCount: entries.length,
          storedCommitments,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/keys/store') {
        const body = await readJsonBody(req);
        const candidate =
          typeof body.raw === 'string'
            ? decodeMachineSecretInput(body.raw)
            : body.secret && typeof body.secret === 'object'
              ? body.secret
              : body;
        const { record } = await saveSecretToMachineVault(candidate, vaultDir);
        sendJson(res, 200, {
          ok: true,
          identityHashHex: record.identityHashHex,
          identityId: record.identityId,
          passkeyAddress: record.passkeyAddress,
          vaultDir,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/keys/export') {
        const body = await readJsonBody(req);
        const target = normalizeCommitmentHex(
          typeof body.identityHashHex === 'string' ? body.identityHashHex : null
        );
        if (!target) {
          sendJson(res, 400, {
            ok: false,
            error: 'Missing or invalid 32-byte identityHashHex.',
          });
          return;
        }
        const secret = await loadSecretFromMachineVault(target, vaultDir);
        if (!secret) {
          sendJson(res, 404, {
            ok: false,
            error: `No ZK key found in machine vault (${vaultDir}) for ${target}.`,
          });
          return;
        }
        sendJson(res, 200, { ok: true, secret });
        return;
      }

      if (req.method === 'POST' && pathname === '/prove') {
        const body = await readJsonBody(req);
        const intent = (body.intent && typeof body.intent === 'object' ? body.intent : body) as Record<
          string,
          any
        >;
        const intentToken = String(intent.intentToken || '').trim();
        const identityHashHex = normalizeCommitmentHex(String(intent.identityHashHex || ''));
        const nonceClean = String(intent.nonceHex || '')
          .trim()
          .replace(/^0x/i, '');
        const expectedIntentHashHex = normalizeCommitmentHex(String(intent.intentHashHex || ''));
        const recipient = String(intent.recipient || '').trim();
        const amountBaseRaw = String(intent.amountBase ?? '').trim();

        if (!intentToken || !identityHashHex || !expectedIntentHashHex || !recipient || !amountBaseRaw) {
          sendJson(res, 400, {
            ok: false,
            error: 'Missing required intent fields (intentToken, identityHashHex, nonceHex, amountBase, recipient, intentHashHex).',
          });
          return;
        }
        if (!/^[0-9a-f]{64}$/i.test(nonceClean)) {
          sendJson(res, 400, { ok: false, error: 'Invalid 32-byte nonceHex in intent.' });
          return;
        }
        if (!/^[0-9]+$/.test(amountBaseRaw)) {
          sendJson(res, 400, { ok: false, error: 'Invalid numeric amountBase in intent.' });
          return;
        }

        const nonce = Uint8Array.from(Buffer.from(nonceClean, 'hex'));
        const amountBase = BigInt(amountBaseRaw);
        const intentCoinKey =
          typeof intent.intentCoinKey === 'string' && intent.intentCoinKey.trim()
            ? intent.intentCoinKey.trim()
            : null;
        const computedIntentHash = computeIntentHash(nonce, amountBase, recipient, intentCoinKey);
        const computedIntentHex = `0x${Buffer.from(computedIntentHash).toString('hex')}`;
        if (computedIntentHex !== expectedIntentHashHex) {
          sendJson(res, 400, {
            ok: false,
            error: `INTENT_HASH_MISMATCH: Local intent hash (${computedIntentHex}) does not match intentHashHex (${expectedIntentHashHex}).`,
          });
          return;
        }

        const secret = await loadSecretFromMachineVault(identityHashHex, vaultDir);
        if (!secret) {
          sendJson(res, 404, {
            ok: false,
            error: `KEY_NOT_FOUND_IN_MACHINE_VAULT: No ZK key found in ${vaultDir} for ${identityHashHex}.`,
          });
          return;
        }

        const identityHashLE = Uint8Array.from(Buffer.from(secret.identityHashLeHex, 'hex'));
        const { proofBytes, publicInputsBytes, verified } = await generateGroth16Proof({
          zk_secret: secret.zk_secret,
          salt: secret.salt,
          w: secret.w,
          identityHashLE,
          nonce,
          amount: amountBase,
          recipient,
          coinType: intentCoinKey,
        });
        if (!verified) {
          sendJson(res, 500, {
            ok: false,
            error: 'Local machine Groth16 proof failed verification.',
          });
          return;
        }

        sendJson(res, 200, {
          ok: true,
          source: 'machine-vault',
          intentToken,
          nonceHex: `0x${nonceClean.toLowerCase()}`,
          proofBytesHex: `0x${Buffer.from(proofBytes).toString('hex')}`,
          publicInputsBytesHex: `0x${Buffer.from(publicInputsBytes).toString('hex')}`,
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/chat-dag/snapshot') {
        const roomKey = url.searchParams.get('roomKey') || '';
        const loaded = loadMachineChatDagSnapshot(roomKey, vaultDir);
        sendJson(res, 200, {
          ok: true,
          found: loaded.found,
          chatDagDir: loaded.chatDagDir,
          snapshot: loaded.snapshot,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/chat-dag/upsert') {
        const body = await readJsonBody(req, MAX_CHAT_DAG_BODY_BYTES);
        const saved = upsertMachineChatDagSnapshot(
          {
            roomKey: String(body.roomKey || ''),
            nodes: Array.isArray(body.nodes) ? body.nodes : [],
            edges: Array.isArray(body.edges) ? body.edges : [],
            queue: Array.isArray(body.queue) ? body.queue : [],
            searchDocs: Array.isArray(body.searchDocs) ? body.searchDocs : [],
            syncMeta: body.syncMeta && typeof body.syncMeta === 'object' ? body.syncMeta : null,
            replace: Boolean(body.replace),
          },
          vaultDir
        );
        sendJson(res, 200, {
          ok: true,
          chatDagDir: saved.chatDagDir,
          nodeCount: saved.nodeCount,
          edgeCount: saved.edgeCount,
          searchDocCount: saved.searchDocCount,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/chat-dag/delete') {
        const body = await readJsonBody(req, 64 * 1024);
        const resDel = deleteMachineChatDagSnapshot(String(body.roomKey || ''), vaultDir);
        sendJson(res, 200, {
          ok: true,
          deleted: resDel.deleted,
          chatDagDir: resDel.chatDagDir,
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: `Not found: ${req.method} ${pathname}` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status =
        msg.startsWith('INVALID_') || msg.startsWith('PAYLOAD_') || msg.includes('mismatch')
          ? 400
          : 500;
      sendJson(res, status, { ok: false, error: msg });
    }
  });
}

export async function startLocalSignerServer(options?: CreateLocalSignerOptions & { port?: number }) {
  const port =
    options?.port !== undefined
      ? options.port
      : Number(process.env.IWALLET_LOCAL_SIGNER_PORT || DEFAULT_LOCAL_SIGNER_PORT);
  const vaultDir = getMachineVaultDir(options?.vaultDir);
  const server = createLocalSignerServer({
    vaultDir,
    allowedOrigins: options?.allowedOrigins,
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, LOCAL_SIGNER_HOST, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  return { server, host: LOCAL_SIGNER_HOST, port: actualPort, vaultDir };
}

const isDirectEntry =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]!) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  startLocalSignerServer()
    .then(async ({ host, port, vaultDir }) => {
      const entries = await listMachineVaultEntries(vaultDir);
      console.log(
        `[iwallet-local-signer] Listening on http://${host}:${port} (loopback-only) | Vault: ${vaultDir} (${entries.length} key${entries.length === 1 ? '' : 's'})`
      );
    })
    .catch((err) => {
      console.error(
        `[iwallet-local-signer] Failed to start:`,
        err instanceof Error ? err.message : err
      );
      process.exit(1);
    });
}
