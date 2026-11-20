export interface AppReleaseMetadata {
  version: string;
  releaseTitle: string;
  highlights: string[];
  releasedAt: string;
}

const DEFAULT_VERSION = '1.4.0';
const DEFAULT_RELEASE_TITLE =
  'Sui DEX & NFT Market Terminal, Smarter Gemini Memory & Persistent Workspace';
const DEFAULT_RELEASE_HIGHLIGHTS: string[] = [
  'Live Sui Token, DEX & Kiosk NFT intelligence with whale swap & floor-sweep tracking',
  'Progressive chat-history learning for Gemini Live + explicit Mic-gated 3D Duplex Orb',
  'Persistent Studio & Settings workspace state across browser reloads',
  'Real-time Sui Vault Bag event listener & automatic incoming coin staging',
];

function parseEnvHighlights(raw?: string): string[] {
  const trimmed = (raw || '').trim();
  if (!trimmed) return DEFAULT_RELEASE_HIGHLIGHTS;
  const parts = trimmed
    .split(/\r?\n|\s*\|\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts.slice(0, 5) : DEFAULT_RELEASE_HIGHLIGHTS;
}

export function getAppReleaseMetadata(): AppReleaseMetadata {
  const version = (process.env.NEXT_PUBLIC_APP_VERSION || DEFAULT_VERSION)
    .trim()
    .replace(/^v/i, '');
  const releaseTitle =
    (process.env.NEXT_PUBLIC_RELEASE_TITLE || DEFAULT_RELEASE_TITLE).trim() ||
    DEFAULT_RELEASE_TITLE;
  const highlights = parseEnvHighlights(process.env.NEXT_PUBLIC_RELEASE_NOTES);

  return {
    version: version || DEFAULT_VERSION,
    releaseTitle,
    highlights,
    releasedAt: '2026-11-20',
  };
}
