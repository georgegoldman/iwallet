import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

let lastEnvScanMs = 0;
let lastEnvMtimeMs = -1;

function resolveBackendEnvFilePath(): string {
  const cwdEnv = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(cwdEnv)) return cwdEnv;
  return path.resolve(process.cwd(), 'backend', '.env');
}

const GEMINI_API_KEY_CANDIDATES = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_GEMINI_API_KEY',
  'GOOGLE_AI_API_KEY',
] as const;

const NON_KEY_GEMINI_VARS = new Set(['GEMINI_LIVE_MODEL', 'GEMINI_LIVE_VOICE']);

export function normalizeEnvKeyName(rawKey: string): string {
  return String(rawKey || '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .trim();
}

export function normalizeEnvKeyValue(rawVal?: string): string {
  return String(rawVal || '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .trim();
}

/**
 * Inspects an environment record for Gemini API key values (supporting normalized
 * whitespace/quoted names and standard aliases) and returns non-secret matching key names.
 */
export function inspectGeminiEnvVars(
  env: Record<string, string | undefined> = process.env
): { apiKey: string; matchedEnvKeys: string[] } {
  const normalizedValues = new Map<string, string>();
  const matchedKeys = new Set<string>();

  for (const [rawKey, rawVal] of Object.entries(env)) {
    const cleanKey = normalizeEnvKeyName(rawKey);
    if (!cleanKey) continue;
    const cleanVal = normalizeEnvKeyValue(rawVal);

    if (cleanVal && !normalizedValues.has(cleanKey)) {
      normalizedValues.set(cleanKey, cleanVal);
    }

    if (
      !NON_KEY_GEMINI_VARS.has(cleanKey.toUpperCase()) &&
      /(?:gemini|google_api|google_ai)/i.test(cleanKey)
    ) {
      const nameTag = rawKey !== cleanKey ? `${cleanKey} [whitespace/quoted name]` : cleanKey;
      matchedKeys.add(cleanVal ? nameTag : `${nameTag} (empty)`);
    }
  }

  let apiKey = '';
  for (const candidate of GEMINI_API_KEY_CANDIDATES) {
    const found = normalizedValues.get(candidate);
    if (found) {
      apiKey = found;
      break;
    }
  }

  return {
    apiKey,
    matchedEnvKeys: [...matchedKeys].sort(),
  };
}

export function getConfiguredGeminiApiKey(): string {
  const now = Date.now();
  if (now - lastEnvScanMs > 1500) {
    lastEnvScanMs = now;
    try {
      const envPath = resolveBackendEnvFilePath();
      if (fs.existsSync(envPath)) {
        const stat = fs.statSync(envPath);
        if (stat.mtimeMs !== lastEnvMtimeMs) {
          lastEnvMtimeMs = stat.mtimeMs;
          const parsed = dotenv.parse(fs.readFileSync(envPath, 'utf8'));
          const { apiKey: hotKey } = inspectGeminiEnvVars(parsed);
          if (hotKey) {
            process.env.GEMINI_API_KEY = hotKey;
          }
        }
      }
    } catch {
      // Ignore transient file read errors
    }
  }

  return inspectGeminiEnvVars(process.env).apiKey;
}
