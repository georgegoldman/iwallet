export interface LiveStatusDiagnostics {
  backendUrl: string;
  reachable: boolean;
  httpStatus: number | null;
  reason: string | null;
  environment: string | null;
  commitSha: string | null;
  matchedEnvKeys?: string[] | null;
}

/** Returns true when running on a local loopback hostname. */
export function isLocalBrowserHost(hostname?: string | null): boolean {
  const h = String(hostname || '').trim().toLowerCase();
  return h === 'localhost' || h === '127.0.0.1';
}

/**
 * Formats an actionable, environment-appropriate diagnostic message when
 * `/api/live-voice/status` is unreachable or reports `available: false`.
 */
export function formatLiveVoiceUnavailableMessage(
  diag: LiveStatusDiagnostics,
  isLocalHost: boolean
): string {
  const originLabel = diag.backendUrl || 'backend';
  if (!diag.reachable) {
    if (diag.httpStatus === 404) {
      return isLocalHost
        ? 'Backend (:3001) does not expose /api/live-voice/status (404) — restart or update backend.'
        : `Live backend (${originLabel}) returned 404 for /api/live-voice/status — verify Railway is deploying the dev branch.`;
    }
    if (isLocalHost) {
      return 'Backend (:3001) is starting or offline — start backend to use Gemini Live voice.';
    }
    return diag.httpStatus
      ? `Live voice backend (${originLabel}) returned HTTP ${diag.httpStatus}.`
      : `Cannot reach live voice backend (${originLabel}) — check Railway status and CORS.`;
  }

  const shaNote = diag.commitSha ? ` [build ${diag.commitSha}]` : '';
  if (isLocalHost && diag.environment !== 'production') {
    return 'Set GEMINI_API_KEY in backend/.env to use Gemini Live voice.';
  }
  const keys = Array.isArray(diag.matchedEnvKeys) ? diag.matchedEnvKeys : null;
  const envDetail =
    keys === null
      ? ''
      : keys.length === 0
        ? ' (0 GEMINI* variables found in active container — check Railway service, production environment, or pending Apply/Deploy).'
        : ` (container keys found: ${keys.join(', ')} — verify GEMINI_API_KEY name and non-empty value).`;
  return `Gemini Live unavailable: active backend (${originLabel}${shaNote}) reports GEMINI_API_KEY is unset.${envDetail}`;
}

/**
 * Formats a diagnostic message when the `/ws/live-voice` WebSocket handshake
 * fails before `session_ready` without a server error frame.
 */
export function formatLiveWebSocketFailureMessage(params: {
  wsBase: string;
  isLocalHost: boolean;
  windowOrigin?: string | null;
}): string {
  const wsEndpoint = `${params.wsBase.replace(/\/$/, '')}/ws/live-voice`;
  let matchesFrontendOrigin = false;
  if (!params.isLocalHost && params.windowOrigin) {
    try {
      const winUrl = new URL(params.windowOrigin);
      const wsUrl = new URL(wsEndpoint);
      matchesFrontendOrigin = winUrl.host.toLowerCase() === wsUrl.host.toLowerCase();
    } catch {
      matchesFrontendOrigin = false;
    }
  }
  if (matchesFrontendOrigin) {
    return `Live WebSocket (${wsEndpoint}) failed — set NEXT_PUBLIC_BACKEND_URL on Vercel to your https:// Railway backend URL.`;
  }
  return `Unable to establish Gemini Live WebSocket (${wsEndpoint}).`;
}
