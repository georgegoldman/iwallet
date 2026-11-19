export interface WakeWordIdentity {
  suinsName?: string | null;
  agentCallName?: string | null;
  agentPronunciation?: string | null;
}

export interface WakePhraseMatchResult {
  matched: boolean;
  wakeLabel: string;
  trailingCommand: string;
}

export function extractSubdomainWakeLabel(identity?: WakeWordIdentity | null): string {
  if (!identity) return '';
  const suins = String(identity.suinsName || '').trim().toLowerCase();
  if (suins) {
    const first = suins.split('.')[0]?.replace(/^@+/, '').trim() || '';
    if (first) return first;
  }
  return String(identity.agentCallName || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
}

export function computeWakePhoneticSkeleton(word: string): string {
  const base = String(word || '')
    .toLowerCase()
    .trim()
    .replace(/[-_'.,!?]/g, '')
    .replace(/ph/g, 'f')
    .replace(/gh/g, 'g')
    .replace(/kn/g, 'n')
    .replace(/wr/g, 'r')
    .replace(/wh/g, 'w')
    .replace(/ck/g, 'k')
    .replace(/qu/g, 'kw')
    .replace(/ge|gi|gy/g, 'j')
    .replace(/j/g, 'j')
    .replace(/x/g, 'ks')
    .replace(/c/g, 'k')
    .replace(/z/g, 's')
    .replace(/y/g, 'i')
    .replace(/[^a-z0-9]/g, '');

  if (!base) return '';
  // Keep leading character + consonant skeleton so vowel shifts ("Goldmen" vs "Goldman", "Jorge" vs "George") align
  const head = base[0]!;
  const tailConsonants = base.slice(1).replace(/[aeiou]/g, '');
  return (head + tailConsonants).replace(/(.)\1+/g, '$1');
}

function boundedEditDistance(a: string, b: string, maxDist: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  const prev = new Array(b.length + 1).fill(0).map((_, idx) => idx);
  const curr = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
      if (curr[j]! < rowMin) rowMin = curr[j]!;
    }
    if (rowMin > maxDist) return maxDist + 1;
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j]!;
  }
  return prev[b.length]!;
}

function cleanTrailingCommand(rawAfter: string): string {
  return rawAfter
    .replace(/^(?:\s*(?:dot|\.)\s*(?:i\s*wallet|iwallet))?(?:\s*(?:dot|\.)\s*sui)?/i, '')
    .replace(/^[\s,.:;!?—-]+/, '')
    .replace(/^(?:please|can you|could you)\s+/i, (m) => m)
    .trim();
}

/**
 * Matches spoken English wake calls for the user's `.iwallet.sui` subdomain name
 * (including multi-word English ASR splits like `"George Goldman"` for `"georgegoldman"`,
 * greeting prefixes like `"Hey George Goldman, what is my balance?"`, and phonetic variants),
 * returning any trailing command spoken after the wake name.
 */
export function matchSubdomainWakePhrase(
  rawTranscript: string,
  identity?: WakeWordIdentity | null
): WakePhraseMatchResult {
  const cleanTranscript = String(rawTranscript || '').trim();
  const primaryLabel = extractSubdomainWakeLabel(identity);
  if (!cleanTranscript || !primaryLabel) {
    return { matched: false, wakeLabel: primaryLabel, trailingCommand: '' };
  }

  const candidatePhrases = Array.from(
    new Set(
      [
        primaryLabel,
        String(identity?.agentCallName || '').trim().replace(/^@+/, ''),
        String(identity?.agentPronunciation || '')
          .trim()
          .replace(/[-_]+/g, ' '),
      ]
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
    )
  );

  // Tokenize transcript with character offsets so we can slice exact trailing commands
  const tokenRegex = /[A-Za-z0-9']+/g;
  const tokens: Array<{ word: string; norm: string; start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = tokenRegex.exec(cleanTranscript)) !== null) {
    const word = m[0];
    const norm = word.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (norm) {
      tokens.push({ word, norm, start: m.index, end: m.index + word.length });
    }
  }

  if (tokens.length === 0) {
    return { matched: false, wakeLabel: primaryLabel, trailingCommand: '' };
  }

  for (const candidate of candidatePhrases) {
    const targetNorm = candidate.toLowerCase().replace(/[^a-z0-9]/g, '');
    const targetSkel = computeWakePhoneticSkeleton(candidate);
    if (targetNorm.length < 2) continue;

    // Sliding 1..4 token window handles ASR splitting compound subdomains ("George Goldman" -> "georgegoldman")
    const maxWin = Math.min(4, tokens.length);
    for (let i = 0; i < tokens.length; i++) {
      let joinedNorm = '';
      for (let len = 1; len <= maxWin && i + len <= tokens.length; len++) {
        const tok = tokens[i + len - 1]!;
        joinedNorm += tok.norm;

        const exactCollapsed = joinedNorm === targetNorm;
        const candSkel = computeWakePhoneticSkeleton(joinedNorm);
        const phoneticMatch =
          targetSkel.length >= 3 &&
          (candSkel === targetSkel ||
            (targetNorm.length >= 7 &&
              candSkel.length >= 5 &&
              boundedEditDistance(candSkel, targetSkel, 1) <= 1));

        if (exactCollapsed || phoneticMatch) {
          const afterSlice = cleanTranscript.slice(tok.end);
          return {
            matched: true,
            wakeLabel: primaryLabel,
            trailingCommand: cleanTrailingCommand(afterSlice),
          };
        }
      }
    }
  }

  return { matched: false, wakeLabel: primaryLabel, trailingCommand: '' };
}
