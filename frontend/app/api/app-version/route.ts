import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import {
  formatModuleIdentifierWords,
  getAppReleaseMetadata,
} from '../../lib/releaseMetadata';

export const dynamic = 'force-dynamic';

const TRIVIAL_SUBJECT_RE =
  /^(?:fix+|wip|update|updates|chore|doc|docs|test|tests|merge\b.*|lint|format|save|temp|refactor)$/i;

function fnv1aHex(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function humanizeSourcePath(rawPath: string): string | null {
  const norm = String(rawPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^"+|"+$/g, '');
  if (!norm) return null;
  const lower = norm.toLowerCase();
  if (
    lower.includes('node_modules/') ||
    lower.includes('.next/') ||
    lower.includes('.next-dev/') ||
    lower.includes('/dist/') ||
    lower.endsWith('lock.yaml') ||
    lower.endsWith('lock.json') ||
    lower.endsWith('.spec.ts') ||
    lower.endsWith('.test.ts') ||
    lower.endsWith('.map')
  ) {
    return null;
  }
  if (!/\.(?:ts|tsx|move|circom|sql)$/.test(lower)) return null;

  const base = path.basename(norm).replace(/\.(?:tsx?|move|circom|sql)$/i, '');
  if (!base || base === 'index' || base === 'types' || base === 'page' || base === 'route') {
    const parent = path.basename(path.dirname(norm));
    if (!parent || parent === 'app' || parent === 'src' || parent === 'api') return null;
    return formatModuleIdentifierWords(parent);
  }
  return formatModuleIdentifierWords(base);
}

function findRepoRoot(): string {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, '.git'))) return cwd;
  const parent = path.resolve(cwd, '..');
  if (fs.existsSync(path.join(parent, '.git'))) return parent;
  return cwd;
}

function readPackageMajorMinor(): string {
  try {
    const pkgPath = path.join(process.cwd(), 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      const parts = String(pkg.version || '')
        .trim()
        .replace(/^v/i, '')
        .split('.');
      if (parts.length >= 2 && /^\d+$/.test(parts[0]!) && /^\d+$/.test(parts[1]!)) {
        return `${parts[0]}.${parts[1]}`;
      }
    }
  } catch {
    // ignore
  }
  return '1.5';
}

function runGit(repoRoot: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 900,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

interface CachedFrontendVersionPayload {
  expiresAtMs: number;
  version: string;
  uiBuildId: string;
  commitSha: string | null;
  changedModules: string[];
  releaseTitle: string;
  highlights: string[];
}

let cachedPayload: CachedFrontendVersionPayload | null = null;

function buildFrontendVersionSnapshot(): CachedFrontendVersionPayload {
  const now = Date.now();
  if (cachedPayload && cachedPayload.expiresAtMs > now) {
    return cachedPayload;
  }

  const envOverrides = getAppReleaseMetadata();
  const repoRoot = findRepoRoot();
  const baseMajorMinor = readPackageMajorMinor();

  const vercelSha = (
    process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ||
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.NEXT_PUBLIC_APP_BUILD_ID ||
    ''
  )
    .trim()
    .slice(0, 12);

  const commitCountRaw = runGit(repoRoot, ['rev-list', '--count', 'HEAD']);
  const headSha = runGit(repoRoot, ['rev-parse', '--short=7', 'HEAD']) || vercelSha.slice(0, 7) || null;
  const statusRaw = runGit(repoRoot, ['status', '--porcelain']);
  const logRaw = runGit(repoRoot, ['log', '-n', '5', '--pretty=format:%h|%s']);

  const dirtyPaths: string[] = [];
  const uiContentSigParts: string[] = [];

  if (statusRaw) {
    for (const line of statusRaw.split(/\r?\n/)) {
      if (line.length < 4) continue;
      const rel = line.slice(3).trim().split(' -> ').pop()?.trim() || '';
      if (!rel) continue;
      dirtyPaths.push(rel);
      if (rel.startsWith('frontend/app/')) {
        try {
          const abs = path.join(repoRoot, rel);
          if (fs.existsSync(abs)) {
            const st = fs.statSync(abs);
            if (st.isFile()) {
              uiContentSigParts.push(`${rel}:${st.size}:${Math.floor(st.mtimeMs)}`);
            }
          } else {
            uiContentSigParts.push(`${rel}:deleted`);
          }
        } catch {
          uiContentSigParts.push(rel);
        }
      }
    }
  }

  const headPaths =
    dirtyPaths.length === 0
      ? (runGit(repoRoot, ['show', '--pretty=format:', '--name-only', 'HEAD']) || '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  const activePaths = dirtyPaths.length > 0 ? dirtyPaths : headPaths;
  const changedModules = Array.from(
    new Set(activePaths.map(humanizeSourcePath).filter((m): m is string => Boolean(m)))
  );

  const meaningfulCommits: Array<{ sha: string; subject: string }> = [];
  if (logRaw) {
    for (const row of logRaw.split(/\r?\n/)) {
      const idx = row.indexOf('|');
      if (idx <= 0) continue;
      const sha = row.slice(0, idx).trim();
      const subject = row.slice(idx + 1).trim();
      if (subject.length >= 6 && !TRIVIAL_SUBJECT_RE.test(subject)) {
        meaningfulCommits.push({ sha, subject });
      }
    }
  }

  let nextBuildId = '';
  if (vercelSha) {
    nextBuildId = vercelSha;
  } else if (uiContentSigParts.length > 0) {
    nextBuildId = `${headSha || 'dev'}-${fnv1aHex(uiContentSigParts.sort().join('|')).slice(0, 7)}`;
  } else if (headSha) {
    nextBuildId = headSha;
  } else {
    try {
      const buildIdPath = path.join(process.cwd(), '.next', 'BUILD_ID');
      if (fs.existsSync(buildIdPath)) {
        nextBuildId = fs.readFileSync(buildIdPath, 'utf8').trim().slice(0, 12);
      }
    } catch {
      // ignore
    }
  }
  if (!nextBuildId) {
    nextBuildId = baseMajorMinor;
  }

  const commitCount = commitCountRaw && /^\d+$/.test(commitCountRaw) ? Number(commitCountRaw) : null;
  const patchNum =
    commitCount !== null ? (dirtyPaths.length > 0 ? commitCount + 1 : commitCount) : null;
  const version =
    envOverrides.version ||
    (patchNum !== null ? `${baseMajorMinor}.${patchNum}` : `${baseMajorMinor}.0`);

  const envCommitMsg = (process.env.VERCEL_GIT_COMMIT_MESSAGE || '').split(/\r?\n/)[0]!.trim();
  let releaseTitle = envOverrides.releaseTitle || '';
  if (!releaseTitle && envCommitMsg && !TRIVIAL_SUBJECT_RE.test(envCommitMsg)) {
    releaseTitle = envCommitMsg;
  }
  if (!releaseTitle && changedModules.length > 0) {
    const top = changedModules.slice(0, 3).join(', ');
    const more = changedModules.length > 3 ? ` +${changedModules.length - 3} more` : '';
    releaseTitle = `Updated ${top}${more}`;
  }
  if (!releaseTitle && meaningfulCommits.length > 0) {
    releaseTitle = meaningfulCommits[0]!.subject;
  }
  if (!releaseTitle) {
    releaseTitle = `Application build #${nextBuildId.slice(0, 7)}`;
  }

  const highlights: string[] = [...envOverrides.highlights];
  if (highlights.length === 0) {
    if (changedModules.length > 0) {
      const rest = changedModules.length > 6 ? ` (+${changedModules.length - 6} more)` : '';
      highlights.push(`Updated modules in this build: ${changedModules.slice(0, 6).join(', ')}${rest}`);
    }
    for (const c of meaningfulCommits.slice(0, 2)) {
      highlights.push(`${c.subject} (${c.sha})`);
    }
  }

  cachedPayload = {
    expiresAtMs: now + 5_000,
    version,
    uiBuildId: nextBuildId,
    commitSha: headSha,
    changedModules,
    releaseTitle,
    highlights,
  };
  return cachedPayload;
}

export async function GET() {
  const snap = buildFrontendVersionSnapshot();

  return NextResponse.json(
    {
      ok: true,
      version: snap.version,
      uiBuildId: snap.uiBuildId,
      commitSha: snap.commitSha,
      changedModules: snap.changedModules,
      releaseTitle: snap.releaseTitle,
      highlights: snap.highlights,
      checkedAt: new Date().toISOString(),
    },
    {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      },
    }
  );
}
