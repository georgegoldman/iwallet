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
  // Keep leading character + consonant skeleton so vowel shifts ("Goldmen" vs "Goldman", "Jorge" vs "George") align.
  // Collapse consecutive duplicate letters only, preserving distinct numeric suffixes ("test2" vs "test22").
  const head = base[0]!;
  const tailConsonants = base.slice(1).replace(/[aeiou]/g, '');
  return (head + tailConsonants).replace(/([a-z])\1+/g, '$1');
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

  // Tokenize transcript with character offsets so we can slice exact trailing commands.
  // Skip explicit @mentions (e.g. "@test") so recipient handles never trigger a self wake match.
  const tokenRegex = /[A-Za-z0-9']+/g;
  const tokens: Array<{ word: string; norm: string; start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = tokenRegex.exec(cleanTranscript)) !== null) {
    if (m.index > 0 && cleanTranscript[m.index - 1] === '@') {
      continue;
    }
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

export interface SpokenAgentWakeCallMatch {
  called: boolean;
  normalizedText: string;
  callName: string;
  pronunciation: string;
}

const RECIPIENT_PREPOSITION_RE =
  /^(?:to|for|from|into|onto|at|pay|paying|tip|tipping|wire|wiring)$/i;

function isProtectedWakeToken(rawToken: string): boolean {
  const token = rawToken.trim();
  if (!token) return false;
  // Never match or rewrite explicit @mentions, emails, domains (e.g. test.iwallet.sui), URLs, or hex addresses.
  if (token.startsWith('@') || token.includes('@')) return true;
  const stripped = token.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '');
  if (/^0x[a-f0-9]+$/i.test(stripped)) return true;
  if (/[a-z0-9]\.[a-z0-9]/i.test(token) || token.includes('://')) return true;
  return false;
}

function isPrecededByRecipientPreposition(words: string[], index: number): boolean {
  if (index <= 0) return false;
  const prev = words[index - 1] || '';
  if (/[,.;:!?]$/.test(prev)) return false;
  const prevClean = prev.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '');
  return RECIPIENT_PREPOSITION_RE.test(prevClean);
}

/**
 * Phonetic skeleton used for spoken wake-call matching.
 * Preserves numeric suffixes ("test" !== "test2" !== "test22") so numbered handles never collide.
 */
export function computeSpokenPhoneticSkeleton(word: string): string {
  return String(word || '')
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
    .replace(/x/g, 'ks')
    .replace(/c/g, 'k')
    .replace(/z/g, 's')
    .replace(/y/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/ee/g, 'i')
    .replace(/ai|ay|ei/g, 'a')
    .replace(/ey/g, 'i')
    .replace(/oh/g, 'o')
    .replace(/ah|uh/g, 'a')
    .replace(/eh/g, 'e')
    .replace(/[^a-z0-9]/g, '')
    .replace(/([a-z])\1+/g, '$1');
}

/**
 * Detects (and for spoken ASR input only, normalizes) the user's agent wake call while
 * strictly protecting `@mentions`, `.sui` domains, hex addresses, recipient targets, and typed text.
 */
export function normalizeSpokenAgentWakeCall(
  rawText: string,
  params: {
    callName?: string | null;
    pronunciation?: string | null;
    /** Only rewrite phonetic approximations for spoken ASR transcripts; never rewrite typed text. */
    allowRewrite?: boolean;
  }
): SpokenAgentWakeCallMatch {
  const cleanText = String(rawText || '').trim();
  const callName = String(params.callName || '').trim();
  const pronunciation = String(params.pronunciation || callName).trim();
  if (!cleanText || !callName) {
    return { called: false, normalizedText: cleanText, callName: '', pronunciation: '' };
  }

  const allowRewrite = params.allowRewrite !== false;
  const lowerCall = callName.toLowerCase();
  const lowerPron = pronunciation.toLowerCase();
  const pronSpaced = lowerPron.replace(/[-_]+/g, ' ').trim();
  const pronTokens = pronSpaced.split(/\s+/).filter(Boolean);
  const pronJoined = pronTokens.join('');

  const words = cleanText.split(/\s+/);

  // 1. Exact standalone word match for callName (never inside @mentions, domains, or after recipient prepositions)
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (isProtectedWakeToken(w) || isPrecededByRecipientPreposition(words, i)) continue;
    const puncMatch = w.match(/^([^a-zA-Z0-9@]*)([a-zA-Z0-9'-]+)([^a-zA-Z0-9]*)$/);
    const core = puncMatch ? puncMatch[2]! : '';
    if (core && core.toLowerCase() === lowerCall) {
      return { called: true, normalizedText: cleanText, callName, pronunciation };
    }
  }

  // 2. Multi-word pronunciation match (e.g. "george goldman" or "t e s t 2")
  if (pronTokens.length >= 2) {
    let matchedMulti = false;
    const rebuilt: string[] = [];
    for (let i = 0; i < words.length; ) {
      let windowMatches =
        i + pronTokens.length <= words.length && !isPrecededByRecipientPreposition(words, i);
      if (windowMatches) {
        for (let j = 0; j < pronTokens.length; j++) {
          const tok = words[i + j]!;
          if (isProtectedWakeToken(tok)) {
            windowMatches = false;
            break;
          }
          if (j < pronTokens.length - 1 && /[.!?]$/.test(tok)) {
            windowMatches = false;
            break;
          }
          const pm = tok.match(/^([^a-zA-Z0-9@]*)([a-zA-Z0-9'-]+)([^a-zA-Z0-9]*)$/);
          if (!pm || pm[2]!.toLowerCase() !== pronTokens[j]) {
            windowMatches = false;
            break;
          }
        }
      }
      if (windowMatches) {
        matchedMulti = true;
        if (!allowRewrite) {
          return { called: true, normalizedText: cleanText, callName, pronunciation };
        }
        const firstMatch = words[i]!.match(/^([^a-zA-Z0-9@]*)([a-zA-Z0-9'-]+)([^a-zA-Z0-9]*)$/);
        const lastMatch = words[i + pronTokens.length - 1]!.match(
          /^([^a-zA-Z0-9@]*)([a-zA-Z0-9'-]+)([^a-zA-Z0-9]*)$/
        );
        rebuilt.push(`${firstMatch?.[1] || ''}${callName}${lastMatch?.[3] || ''}`);
        i += pronTokens.length;
      } else {
        rebuilt.push(words[i]!);
        i += 1;
      }
    }
    if (matchedMulti) {
      return {
        called: true,
        normalizedText: rebuilt.join(' '),
        callName,
        pronunciation,
      };
    }
  }

  // Typed chat prompts must NEVER be phonetically rewritten.
  if (!allowRewrite) {
    return { called: false, normalizedText: cleanText, callName, pronunciation };
  }

  // 3. Single-word pronunciation / phonetic skeleton rewrite for spoken ASR transcripts only
  const skelCall = computeSpokenPhoneticSkeleton(callName);
  const skelPron = computeSpokenPhoneticSkeleton(pronunciation);
  let matched = false;
  const mapped = words.map((w, idx) => {
    if (isProtectedWakeToken(w) || isPrecededByRecipientPreposition(words, idx)) {
      return w;
    }
    const puncMatch = w.match(/^([^a-zA-Z0-9@]*)([a-zA-Z0-9'-]+)([^a-zA-Z0-9]*)$/);
    if (!puncMatch) return w;
    const core = puncMatch[2]!;
    const coreLower = core.toLowerCase();
    const skel = computeSpokenPhoneticSkeleton(core);
    if (
      (pronJoined && coreLower === pronJoined) ||
      (skel.length >= 2 && (skel === skelCall || skel === skelPron))
    ) {
      matched = true;
      return `${puncMatch[1]}${callName}${puncMatch[3]}`;
    }
    return w;
  });

  return {
    called: matched,
    normalizedText: matched ? mapped.join(' ') : cleanText,
    callName,
    pronunciation,
  };
}
