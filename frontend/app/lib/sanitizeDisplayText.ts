const FRONTEND_INTERNAL_ERROR_LEAK_RE =
  /(?:GAS_STATION_LOW_SUI|GAS_STATION_UNAVAILABLE|InsufficientGas|insufficient\s+MIST\s+for\s+gas|Transaction resolution failed|PGRST205|Could not find the table\s+'[^']+'\s+in the schema cache|MCP error -\d+|iwallet-[a-z0-9-]+-mcp|faucet\.sui\.io|deploymentMode\s*=|"_mcp"\s*:|"errorCode"\s*:|"ok"\s*:\s*false)/i;

function friendlyMessageForLeakedTool(toolOrText: string): string {
  const lower = toolOrText.toLowerCase();
  if (lower.includes('launch_nft_collection') || lower.includes('nft collection')) {
    return 'There was a problem trying to create your NFT collection. Please try again in a moment.';
  }
  if (lower.includes('mint_nft') || lower.includes('minting')) {
    return 'There was a problem trying to mint your NFT. Please try again in a moment.';
  }
  if (lower.includes('nft') || lower.includes('kiosk')) {
    return 'There was a problem completing that NFT action. Please try again in a moment.';
  }
  if (lower.includes('launch_and_tunnel')) {
    return 'There was a problem launching your token. Please try again in a moment.';
  }
  return 'There was a problem completing your request. Please try again in a moment.';
}

/**
 * Defense-in-depth display sanitizer ensuring raw MCP JSON error envelopes or Sui/DB/RPC
 * internals (including already-persisted legacy history rows) NEVER render on screen.
 */
export function sanitizeAgentDisplayText(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace && firstBrace <= 48) {
    try {
      const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        (parsed.ok === false ||
          typeof parsed.errorCode === 'string' ||
          (parsed._mcp && (parsed.ok === false || typeof parsed.error === 'string')))
      ) {
        const toolHint = String(parsed._mcp?.tool || parsed.error || trimmed);
        return friendlyMessageForLeakedTool(toolHint);
      }
    } catch {
      // Not valid JSON; fall through to regex check
    }
  }

  if (FRONTEND_INTERNAL_ERROR_LEAK_RE.test(trimmed)) {
    return friendlyMessageForLeakedTool(trimmed);
  }

  return trimmed;
}
