import fs from 'node:fs';
import path from 'node:path';

export interface BackendBuildInfo {
  startedAt: string;
  distBuiltAt: string | null;
  /** True when the compiled code on disk is newer than the running process (it needs a restart). */
  stale: boolean;
}

function newestMtimeMs(dir: string, depth = 0): number {
  let newest = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < 6 && e.name !== 'node_modules') newest = Math.max(newest, newestMtimeMs(full, depth + 1));
    } else if (/\.(?:js|mjs|cjs)$/.test(e.name)) {
      try {
        newest = Math.max(newest, fs.statSync(full).mtimeMs);
      } catch {
        // file vanished mid-rebuild
      }
    }
  }
  return newest;
}

let cached: { atMs: number; value: number } | null = null;

export function resolveDistDir(entryPath: string | undefined = process.argv[1]): string | null {
  if (!entryPath) return null;
  const dir = path.dirname(entryPath);
  return path.basename(dir) === 'dist' ? dir : fs.existsSync(path.join(dir, 'dist')) ? path.join(dir, 'dist') : null;
}

/** `now`/`uptimeSec`/`distNewestMs` are injectable for tests. */
export function getBackendBuildInfo(overrides?: {
  nowMs?: number;
  uptimeSec?: number;
  distNewestMs?: number | null;
}): BackendBuildInfo {
  const nowMs = overrides?.nowMs ?? Date.now();
  const startedMs = nowMs - (overrides?.uptimeSec ?? process.uptime()) * 1000;

  let distNewest: number | null;
  if (overrides && 'distNewestMs' in overrides) {
    distNewest = overrides.distNewestMs ?? null;
  } else if (cached && nowMs - cached.atMs < 2000) {
    distNewest = cached.value || null;
  } else {
    const distDir = resolveDistDir();
    const value = distDir ? newestMtimeMs(distDir) : 0;
    cached = { atMs: nowMs, value };
    distNewest = value || null;
  }

  return {
    startedAt: new Date(startedMs).toISOString(),
    distBuiltAt: distNewest ? new Date(distNewest).toISOString() : null,
    stale: distNewest !== null && distNewest > startedMs + 1500,
  };
}
