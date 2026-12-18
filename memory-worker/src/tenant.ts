/**
 * Tenant isolation helpers shared by the Worker and the Supabase backfill script.
 *
 * Vectorize limits namespaces and vector IDs to 64 bytes, so every tenant namespace is the first
 * 32 hex chars (16 bytes) of SHA-256. All callers MUST normalize inputs identically (trim + lowercase).
 */

const encoder = new TextEncoder();

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) hex += bytes[i]!.toString(16).padStart(2, '0');
  return hex;
}

export function normalizeKey(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase();
}

/** Memory tenant namespace: first 32 hex chars of SHA-256("<agent_identity_id>:<user_key>"). */
export async function tenantNamespace(agentIdentityId: string, userKey: string): Promise<string> {
  const agent = normalizeKey(agentIdentityId);
  const user = normalizeKey(userKey);
  return (await sha256Hex(`${agent}:${user}`)).slice(0, 32);
}

/** Chat tenant namespace (chat_search_index is keyed by room_key): first 32 hex chars of SHA-256(room_key). */
export async function roomNamespace(roomKey: string): Promise<string> {
  return (await sha256Hex(normalizeKey(roomKey))).slice(0, 32);
}

/** Short token stored in the FTS table so a MATCH can be narrowed to one room inside the index. */
export async function roomTag(roomKey: string): Promise<string> {
  return `rz${(await sha256Hex(`room_tag:${normalizeKey(roomKey)}`)).slice(0, 20)}`;
}

/** Vectorize vector id for a chat node (node ids can be up to ~96 chars; the id limit is 64 bytes). */
export async function chatVectorId(nodeId: string): Promise<string> {
  return (await sha256Hex(`chat_node:${String(nodeId).trim()}`)).slice(0, 32);
}

/** Vectorize vector id for a semantic memory row. */
export function memoryVectorId(id: number | string): string {
  return String(id);
}
