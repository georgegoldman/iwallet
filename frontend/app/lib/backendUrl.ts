/**
 * Normalizes a configured backend URL (`NEXT_PUBLIC_BACKEND_URL` / `INTERNAL_BACKEND_URL`):
 * - Trims whitespace and accidental surrounding quotes
 * - Rejects unexpanded or redacted placeholders
 * - Remaps legacy local port `:3005` -> `:3001`
 * - Prepends `http://` for localhost/127.0.0.1 or `https://` for bare public hostnames
 */
export function normalizeBackendOrigin(raw?: string | null): string {
  let cleaned = (raw || '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .trim();
  if (!cleaned || cleaned.includes('[') || /\s/.test(cleaned)) {
    return '';
  }
  cleaned = cleaned.replace('localhost:3005', 'localhost:3001').replace(/\/+$/, '');
  const withScheme = /^https?:\/\//i.test(cleaned)
    ? cleaned
    : /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(cleaned)
      ? `http://${cleaned}`
      : `https://${cleaned}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.origin;
  } catch {
    return '';
  }
}

/**
 * Safely parses a JSON API response and surfaces HTTP status + text snippet
 * whenever a proxy/upstream returns plain text or HTML instead of JSON.
 */
export async function parseApiJsonResponse<T = any>(res: Response, context: string): Promise<T> {
  const raw = await res.text();
  if (!raw) {
    if (!res.ok) {
      throw new Error(`Backend ${context} failed (HTTP ${res.status})`);
    }
    return {} as T;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    const snippet = raw.replace(/\s+/g, ' ').trim().slice(0, 140);
    throw new Error(`Backend ${context} returned non-JSON (HTTP ${res.status}): ${snippet}`);
  }
}
