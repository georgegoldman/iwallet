import { HttpError, type Json } from './types';

/** D1 allows at most 100 bound parameters per statement; keep IN (...) lists well below that. */
export const MAX_IN_PARAMS = 90;

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function placeholders(n: number): string {
  return new Array(n).fill('?').join(',');
}

export function asObject(v: unknown, label: string): Json {
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    throw new HttpError(400, `${label} must be an object`);
  }
  return v as Json;
}

export function reqString(v: unknown, label: string): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new HttpError(400, `${label} is required`);
  return s;
}

export function optString(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  return s || null;
}

export function intIn(v: unknown, fallback: number, min: number, max: number): number {
  const n = Math.trunc(Number(v ?? fallback));
  return Math.min(Math.max(Number.isFinite(n) ? n : fallback, min), max);
}

export function parseJsonText<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function isoFromMs(ms: unknown): string {
  const n = Number(ms);
  return new Date(Number.isFinite(n) && n > 0 ? n : Date.now()).toISOString();
}

export function stringArray(v: unknown, max = 64): string[] {
  return Array.isArray(v)
    ? v
        .map((x) => String(x ?? '').trim())
        .filter(Boolean)
        .slice(0, max)
    : [];
}

export function embeddingArray(v: unknown, label: string): number[] {
  if (!Array.isArray(v) || v.length === 0) throw new HttpError(400, `${label} must be a number[]`);
  return v as number[];
}
