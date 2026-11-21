export interface AppReleaseMetadata {
  version: string | null;
  releaseTitle: string | null;
  highlights: string[];
}

export function parseReleaseNotesList(raw?: string | null): string[] {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return [];
  return trimmed
    .split(/\r?\n|\s*\|\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 5);
}

export function formatModuleIdentifierWords(raw: string): string {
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
    .replace(/\bUi\b/gi, 'UI');
}

/**
 * Returns ONLY explicit deployment environment overrides (`NEXT_PUBLIC_APP_VERSION`,
 * `NEXT_PUBLIC_RELEASE_TITLE`, `NEXT_PUBLIC_RELEASE_NOTES`) — zero hardcoded release copy.
 */
export function getAppReleaseMetadata(): AppReleaseMetadata {
  const envVersion = (process.env.NEXT_PUBLIC_APP_VERSION || '').trim().replace(/^v/i, '');
  const envTitle = (
    process.env.NEXT_PUBLIC_RELEASE_TITLE ||
    process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_MESSAGE ||
    ''
  )
    .split(/\r?\n/)[0]!
    .trim();
  const highlights = parseReleaseNotesList(process.env.NEXT_PUBLIC_RELEASE_NOTES);

  return {
    version: envVersion || null,
    releaseTitle: envTitle || null,
    highlights,
  };
}
