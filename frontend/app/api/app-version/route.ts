import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { getAppReleaseMetadata } from '../../lib/releaseMetadata';

export const dynamic = 'force-dynamic';

const PROCESS_BOOT_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function resolveUiBuildId(): string {
  const envCommit = (
    process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ||
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.NEXT_PUBLIC_APP_BUILD_ID ||
    ''
  ).trim();
  if (envCommit) {
    return envCommit.slice(0, 12);
  }

  try {
    const buildIdPath = path.join(process.cwd(), '.next', 'BUILD_ID');
    if (fs.existsSync(buildIdPath)) {
      const id = fs.readFileSync(buildIdPath, 'utf8').trim();
      if (id) return id.slice(0, 12);
    }
  } catch {
    // Ignore filesystem errors in edge/serverless environments
  }

  return `dev-${PROCESS_BOOT_ID}`;
}

export async function GET() {
  const uiBuildId = resolveUiBuildId();
  const meta = getAppReleaseMetadata();

  return NextResponse.json(
    {
      ok: true,
      version: meta.version,
      uiBuildId,
      releaseTitle: meta.releaseTitle,
      highlights: meta.highlights,
      releasedAt: meta.releasedAt,
      checkedAt: new Date().toISOString(),
    },
    {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      },
    }
  );
}
