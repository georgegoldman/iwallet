/** Vector helpers: Matryoshka truncation + L2 normalization (text-embedding-3-* supports prefix truncation). */

export const DEFAULT_EMBEDDING_DIMENSIONS = 512;

export function parseDimensions(raw: unknown, fallback = DEFAULT_EMBEDDING_DIMENSIONS): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n <= 4096 ? n : fallback;
}

export function l2Normalize(vec: ArrayLike<number>): number[] {
  const out = new Array<number>(vec.length);
  let normSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const v = Number(vec[i]);
    const safe = Number.isFinite(v) ? v : 0;
    out[i] = safe;
    normSq += safe * safe;
  }
  const norm = Math.sqrt(normSq);
  if (norm < 1e-12) return out.fill(0);
  for (let i = 0; i < out.length; i += 1) out[i] = out[i]! / norm;
  return out;
}

/**
 * Converts an incoming embedding to the index dimension: vectors LONGER than `dims` are truncated to
 * their first `dims` floats (Matryoshka) and everything is re-normalized; SHORTER vectors are rejected.
 */
export function toIndexVector(vec: ArrayLike<number>, dims: number): number[] {
  if (!vec || vec.length < dims) {
    throw new Error(`embedding has ${vec?.length ?? 0} dimensions; index requires ${dims}`);
  }
  const sliced = Array.prototype.slice.call(vec, 0, dims) as number[];
  return l2Normalize(sliced);
}
