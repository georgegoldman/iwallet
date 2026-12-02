/**
 * Extracts a canonical `@handle`, `<name>.iwallet.sui`, or `0x...` address from a free-form
 * SQL fact value (e.g. `"@david (david.iwallet.sui)"` -> `"david.iwallet.sui"`).
 */
export function extractTargetFromFactValue(rawValue: string): string | null {
  const val = String(rawValue || '').trim();
  if (!val) return null;

  const domainMatch = val.match(/\b([a-z0-9-]{2,}\.iwallet\.sui)\b/i);
  if (domainMatch) return domainMatch[1]!.toLowerCase();

  const extSuiMatch = val.match(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.sui)\b/i);
  if (extSuiMatch) return extSuiMatch[1]!.toLowerCase();

  const handleMatch = val.match(/@([a-z0-9_-]{2,})/i);
  if (handleMatch) return `@${handleMatch[1]!.toLowerCase()}`;

  const hexMatch = val.match(/\b(0x[a-fA-F0-9]{40,64})\b/);
  if (hexMatch) return hexMatch[1]!.toLowerCase();

  if (/^[a-z0-9-]{3,32}$/i.test(val)) {
    return `@${val.toLowerCase()}`;
  }
  return null;
}
