import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface ToolDigestEntry {
  hash: string;
  summary: string;
}

export interface LiveToolLike {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface ReleaseTelemetrySnapshot {
  version: string;
  buildId: string;
  commitSha: string | null;
  toolCount: number;
  toolSignature: string;
  toolNames: string[];
  toolDigests: Record<string, ToolDigestEntry>;
  changedModules: string[];
  releaseTitle: string;
  highlights: string[];
  checkedAt: string;
}

const TRIVIAL_COMMIT_RE =
  /^(?:fix+|wip|update|updates|chore|doc|docs|test|tests|merge\b.*|lint|format|save|temp|refactor)$/i;

export function fnv1aHex(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function isTrivialCommitSubject(subject: string): boolean {
  const clean = String(subject || '').trim();
  if (!clean || clean.length < 6) return true;
  return TRIVIAL_COMMIT_RE.test(clean);
}

/**
 * Converts a source path (e.g. `frontend/app/components/OnChainEChartsLineCard.tsx` or
 * `backend/src/market/sui-echarts-line.ts`) into a clean human-readable module name,
 * ignoring lockfiles, tests, and build artifacts.
 */
export function humanizeModulePath(rawPath: string): string | null {
  const normalized = String(rawPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^"+|"+$/g, '');
  if (!normalized) return null;

  const lower = normalized.toLowerCase();
  if (
    lower.includes('node_modules/') ||
    lower.includes('.next/') ||
    lower.includes('.next-dev/') ||
    lower.includes('/dist/') ||
    lower.endsWith('lock.yaml') ||
    lower.endsWith('lock.json') ||
    lower.endsWith('.spec.ts') ||
    lower.endsWith('.test.ts') ||
    lower.endsWith('.map') ||
    lower.endsWith('.db') ||
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg')
  ) {
    return null;
  }

  if (!/\.(?:ts|tsx|move|circom|sql)$/.test(lower)) {
    return null;
  }

  const base = path.basename(normalized).replace(/\.(?:tsx?|move|circom|sql)$/i, '');
  if (!base || base === 'index' || base === 'types' || base === 'main') {
    const parent = path.basename(path.dirname(normalized));
    if (!parent || parent === 'src' || parent === 'app') return null;
    return formatIdentifierWords(parent);
  }

  return formatIdentifierWords(base);
}

export function formatIdentifierWords(raw: string): string {
  return raw
    .replace(/\.(controller|service|module|gateway|middleware|guard|tool|store|scope)$/i, ' $1')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .replace(/\b(?:E Charts|Echarts)\b/gi, 'ECharts')
    .replace(/\b(?:On Chain|Onchain)\b/gi, 'OnChain')
    .replace(/\b(?:I Wallet|Iwallet)\b/gi, 'iWallet')
    .replace(/\b(?:Sui Ns|Suins)\b/gi, 'SuiNS')
    .replace(/\b(?:Web Socket|Websocket)\b/gi, 'WebSocket')
    .replace(/\bSui\b/gi, 'Sui')
    .replace(/\bNft(s?)\b/gi, 'NFT$1')
    .replace(/\bDex\b/gi, 'DEX')
    .replace(/\bMcp\b/gi, 'MCP')
    .replace(/\bOhlcv\b/gi, 'OHLCV')
    .replace(/\bApi\b/gi, 'API')
    .replace(/\bZk\b/gi, 'ZK')
    .replace(/\bUi\b/gi, 'UI')
    .replace(/\bDb\b/gi, 'DB');
}

function compactOneLineSummary(desc?: string): string {
  const clean = String(desc || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const firstSentence = clean.split(/(?<=[.!?])\s+/)[0] || clean;
  return firstSentence.length > 130 ? `${firstSentence.slice(0, 127).trimEnd()}…` : firstSentence;
}

export function computeToolRegistryTelemetry(tools: ReadonlyArray<LiveToolLike>): {
  toolNames: string[];
  toolDigests: Record<string, ToolDigestEntry>;
  toolSignature: string;
} {
  const sorted = [...tools].sort((a, b) => a.name.localeCompare(b.name));
  const toolNames: string[] = [];
  const toolDigests: Record<string, ToolDigestEntry> = {};
  const sigParts: string[] = [];

  for (const t of sorted) {
    const schemaJson = t.inputSchema ? JSON.stringify(t.inputSchema) : '';
    const itemHash = fnv1aHex(`${t.name}|${t.description || ''}|${schemaJson}`);
    toolNames.push(t.name);
    toolDigests[t.name] = {
      hash: itemHash,
      summary: compactOneLineSummary(t.description),
    };
    sigParts.push(`${t.name}:${itemHash}`);
  }

  return {
    toolNames,
    toolDigests,
    toolSignature: `${toolNames.length}-${fnv1aHex(sigParts.join('|'))}`,
  };
}

function findRepoRoot(): string {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, '.git'))) return cwd;
  const parent = path.resolve(cwd, '..');
  if (fs.existsSync(path.join(parent, '.git'))) return parent;
  return cwd;
}

function readBaseMajorMinor(repoRoot: string): string {
  const candidates = [
    path.join(repoRoot, 'backend', 'package.json'),
    path.join(repoRoot, 'package.json'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8')) as { version?: string };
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
  }
  return '1.5';
}

function runGitSafe(repoRoot: string, args: string[]): string | null {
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

interface CachedGitTelemetry {
  expiresAtMs: number;
  version: string;
  buildId: string;
  commitSha: string | null;
  changedModules: string[];
  meaningfulCommits: Array<{ sha: string; subject: string }>;
  frontendChangedModules: string[];
  backendChangedModules: string[];
}

let cachedGitTelemetry: CachedGitTelemetry | null = null;

function inspectGitAndWorktreeTelemetry(): CachedGitTelemetry {
  const now = Date.now();
  if (cachedGitTelemetry && cachedGitTelemetry.expiresAtMs > now) {
    return cachedGitTelemetry;
  }

  const repoRoot = findRepoRoot();
  const baseMajorMinor = readBaseMajorMinor(repoRoot);
  const envVersion = (process.env.APP_VERSION || '').trim().replace(/^v/i, '');
  const envSha = (
    process.env.RAILWAY_GIT_COMMIT_SHA ||
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    ''
  )
    .trim()
    .slice(0, 7);

  const countRaw = runGitSafe(repoRoot, ['rev-list', '--count', 'HEAD']);
  const headSha = runGitSafe(repoRoot, ['rev-parse', '--short=7', 'HEAD']) || envSha || null;
  const statusRaw = runGitSafe(repoRoot, ['status', '--porcelain']);
  const logRaw = runGitSafe(repoRoot, ['log', '-n', '6', '--pretty=format:%h|%s']);

  const dirtyPaths: string[] = [];
  const worktreeSigParts: string[] = [];

  if (statusRaw) {
    for (const line of statusRaw.split(/\r?\n/)) {
      if (line.length < 4) continue;
      const rel = line.slice(3).trim().split(' -> ').pop()?.trim() || '';
      if (!rel) continue;
      dirtyPaths.push(rel);
      try {
        const abs = path.join(repoRoot, rel);
        if (fs.existsSync(abs)) {
          const st = fs.statSync(abs);
          if (st.isFile()) {
            worktreeSigParts.push(`${rel}:${st.size}:${Math.floor(st.mtimeMs)}`);
          }
        } else {
          worktreeSigParts.push(`${rel}:deleted`);
        }
      } catch {
        worktreeSigParts.push(rel);
      }
    }
  }

  const headChangedPaths =
    dirtyPaths.length === 0
      ? (runGitSafe(repoRoot, ['show', '--pretty=format:', '--name-only', 'HEAD']) || '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  const activePaths = dirtyPaths.length > 0 ? dirtyPaths : headChangedPaths;
  const frontendSet = new Set<string>();
  const backendSet = new Set<string>();
  const allModulesSet = new Set<string>();

  for (const p of activePaths) {
    const label = humanizeModulePath(p);
    if (!label) continue;
    allModulesSet.add(label);
    if (p.startsWith('frontend/')) {
      frontendSet.add(label);
    } else if (p.startsWith('backend/') || p.startsWith('iwallet-protocol/') || p.startsWith('seal_policy/')) {
      backendSet.add(label);
    }
  }

  const meaningfulCommits: Array<{ sha: string; subject: string }> = [];
  if (logRaw) {
    for (const row of logRaw.split(/\r?\n/)) {
      const sep = row.indexOf('|');
      if (sep <= 0) continue;
      const sha = row.slice(0, sep).trim();
      const subject = row.slice(sep + 1).trim();
      if (!isTrivialCommitSubject(subject)) {
        meaningfulCommits.push({ sha, subject });
      }
    }
  }

  const commitCount = countRaw && /^\d+$/.test(countRaw) ? Number(countRaw) : null;
  const patchNum =
    commitCount !== null ? (dirtyPaths.length > 0 ? commitCount + 1 : commitCount) : null;

  const worktreeHash =
    worktreeSigParts.length > 0 ? fnv1aHex(worktreeSigParts.sort().join('|')).slice(0, 7) : null;

  const computedVersion =
    envVersion ||
    (patchNum !== null ? `${baseMajorMinor}.${patchNum}` : `${baseMajorMinor}.0`);

  const buildId = worktreeHash
    ? `${headSha || 'local'}-${worktreeHash}`
    : headSha || fnv1aHex(`${computedVersion}|${process.pid}`).slice(0, 7);

  cachedGitTelemetry = {
    expiresAtMs: now + 5_000,
    version: computedVersion,
    buildId,
    commitSha: headSha,
    changedModules: [...allModulesSet],
    frontendChangedModules: [...frontendSet],
    backendChangedModules: [...backendSet],
    meaningfulCommits,
  };

  return cachedGitTelemetry;
}

export function synthesizeDynamicReleaseCopy(params: {
  explicitTitle?: string | null;
  explicitNotes?: string | null;
  changedModules: ReadonlyArray<string>;
  frontendChangedModules?: ReadonlyArray<string>;
  backendChangedModules?: ReadonlyArray<string>;
  meaningfulCommits?: ReadonlyArray<{ sha: string; subject: string }>;
  toolCount?: number;
}): { releaseTitle: string; highlights: string[] } {
  const envTitle = (
    params.explicitTitle ||
    process.env.APP_RELEASE_TITLE ||
    process.env.RAILWAY_GIT_COMMIT_MESSAGE ||
    process.env.VERCEL_GIT_COMMIT_MESSAGE ||
    ''
  )
    .split(/\r?\n/)[0]!
    .trim();

  const rawNotes = (params.explicitNotes || process.env.APP_RELEASE_NOTES || '').trim();
  const explicitHighlights = rawNotes
    ? rawNotes
        .split(/\r?\n|\s*\|\s*/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 5)
    : [];

  const modules = params.changedModules || [];
  const feModules = params.frontendChangedModules || [];
  const beModules = params.backendChangedModules || [];
  const commits = params.meaningfulCommits || [];

  let releaseTitle = '';
  if (envTitle && !isTrivialCommitSubject(envTitle)) {
    releaseTitle = envTitle;
  } else if (modules.length > 0) {
    const top = modules.slice(0, 3).join(', ');
    const extra = modules.length > 3 ? ` +${modules.length - 3} more` : '';
    releaseTitle = `Updated ${top}${extra}`;
  } else if (commits.length > 0) {
    releaseTitle = commits[0]!.subject;
  } else {
    releaseTitle = 'New application build deployed';
  }

  const highlights: string[] = [...explicitHighlights];
  if (highlights.length === 0) {
    if (feModules.length > 0) {
      const rest = feModules.length > 5 ? ` (+${feModules.length - 5} more)` : '';
      highlights.push(`UI modules updated: ${feModules.slice(0, 5).join(', ')}${rest}`);
    }
    if (beModules.length > 0) {
      const rest = beModules.length > 5 ? ` (+${beModules.length - 5} more)` : '';
      highlights.push(`Backend & protocol modules updated: ${beModules.slice(0, 5).join(', ')}${rest}`);
    }
    if (feModules.length === 0 && beModules.length === 0 && modules.length > 0) {
      highlights.push(`Modified modules: ${modules.slice(0, 6).join(', ')}`);
    }
    for (const c of commits.slice(0, 2)) {
      highlights.push(`${c.subject} (${c.sha})`);
    }
    if (typeof params.toolCount === 'number' && params.toolCount > 0) {
      highlights.push(`${params.toolCount} live MCP agent tools active in current build`);
    }
  }

  return {
    releaseTitle,
    highlights: highlights.slice(0, 5),
  };
}

export function buildBackendReleaseTelemetry(
  tools: ReadonlyArray<LiveToolLike>
): ReleaseTelemetrySnapshot {
  const gitInfo = inspectGitAndWorktreeTelemetry();
  const { toolNames, toolDigests, toolSignature } = computeToolRegistryTelemetry(tools);
  const { releaseTitle, highlights } = synthesizeDynamicReleaseCopy({
    changedModules: gitInfo.changedModules,
    frontendChangedModules: gitInfo.frontendChangedModules,
    backendChangedModules: gitInfo.backendChangedModules,
    meaningfulCommits: gitInfo.meaningfulCommits,
    toolCount: toolNames.length,
  });

  return {
    version: gitInfo.version,
    buildId: `${gitInfo.buildId}-${toolSignature.slice(-6)}`,
    commitSha: gitInfo.commitSha,
    toolCount: toolNames.length,
    toolSignature,
    toolNames,
    toolDigests,
    changedModules: gitInfo.changedModules,
    releaseTitle,
    highlights,
    checkedAt: new Date().toISOString(),
  };
}
