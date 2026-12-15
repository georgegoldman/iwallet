export type GeminiVoiceGender = 'feminine' | 'masculine';

export type GeminiVoiceId =
  | 'Aoede'
  | 'Kore'
  | 'Leda'
  | 'Zephyr'
  | 'Charon'
  | 'Orus'
  | 'Fenrir'
  | 'Puck';

export type VoiceDictionStyle =
  | 'conversational'
  | 'articulate_executive'
  | 'eloquent_refined'
  | 'concise_direct'
  | 'warm_casual';

export type VoiceAccentLocale = 'en-US' | 'en-GB' | 'en-AU' | 'en-NG';

export interface GeminiVoiceOption {
  id: GeminiVoiceId;
  gender: GeminiVoiceGender;
  label: string;
  tagline: string;
}

export interface VoiceDictionOption {
  id: VoiceDictionStyle;
  label: string;
  description: string;
  promptRule: string;
}

export interface VoiceAccentOption {
  id: VoiceAccentLocale;
  label: string;
  speechLanguageCode: 'en-US' | 'en-GB' | 'en-AU';
  promptRule: string;
}

export interface UserVoicePersona {
  voiceName: GeminiVoiceId;
  gender: GeminiVoiceGender;
  dictionStyle: VoiceDictionStyle;
  accentLocale: VoiceAccentLocale;
  speechLanguageCode: 'en-US' | 'en-GB' | 'en-AU';
  customPersona: string;
}

export interface UserVoiceSettings {
  echoProtectionEnabled: boolean;
  bargeInEnabled: boolean;
  keepScreenAwake: boolean;
}

export function normalizeUserVoiceSettings(
  raw?: Partial<Record<string, any>> | null
): UserVoiceSettings {
  return {
    echoProtectionEnabled:
      typeof raw?.echoProtectionEnabled === 'boolean' ? raw.echoProtectionEnabled : true,
    bargeInEnabled:
      typeof raw?.bargeInEnabled === 'boolean' ? raw.bargeInEnabled : true,
    keepScreenAwake:
      typeof raw?.keepScreenAwake === 'boolean' ? raw.keepScreenAwake : true,
  };
}

export const GEMINI_VOICE_CATALOG: readonly GeminiVoiceOption[] = [
  { id: 'Aoede', gender: 'feminine', label: 'Aoede', tagline: 'Warm & Expressive' },
  { id: 'Kore', gender: 'feminine', label: 'Kore', tagline: 'Poised & Articulate' },
  { id: 'Leda', gender: 'feminine', label: 'Leda', tagline: 'Calm & Reassuring' },
  { id: 'Zephyr', gender: 'feminine', label: 'Zephyr', tagline: 'Bright & Energetic' },
  { id: 'Charon', gender: 'masculine', label: 'Charon', tagline: 'Deep & Authoritative' },
  { id: 'Orus', gender: 'masculine', label: 'Orus', tagline: 'Crisp Executive' },
  { id: 'Fenrir', gender: 'masculine', label: 'Fenrir', tagline: 'Confident & Dynamic' },
  { id: 'Puck', gender: 'masculine', label: 'Puck', tagline: 'Friendly & Upbeat' },
] as const;

export const DICTION_STYLES: readonly VoiceDictionOption[] = [
  {
    id: 'conversational',
    label: 'Warm Conversational',
    description: 'Natural everyday rhythm, friendly & approachable',
    promptRule:
      'Use warm, natural conversational diction with smooth human cadence and approachable phrasing.',
  },
  {
    id: 'articulate_executive',
    label: 'Crisp Executive',
    description: 'Measured pacing, precise elocution & institutional clarity',
    promptRule:
      'Use crisp executive diction: measured, confident pacing, precise elocution, and polished private-banker clarity.',
  },
  {
    id: 'eloquent_refined',
    label: 'Refined & Eloquent',
    description: 'Cultivated vocabulary, poised articulation & graceful flow',
    promptRule:
      'Use refined, eloquent diction with cultivated word choice, poised articulation, and graceful sentence cadence.',
  },
  {
    id: 'concise_direct',
    label: 'Direct & Minimal',
    description: 'Crisp, clipped, ultra-brief answers with zero fluff',
    promptRule:
      'Use direct, minimal diction: speak in short, crisp, to-the-point sentences with zero filler words.',
  },
  {
    id: 'warm_casual',
    label: 'Relaxed & Casual',
    description: 'Easygoing, colloquial & upbeat everyday tone',
    promptRule:
      'Use relaxed, easygoing casual diction—friendly, upbeat, and natural like a close tech-savvy friend.',
  },
] as const;

export const ACCENT_LOCALES: readonly VoiceAccentOption[] = [
  {
    id: 'en-US',
    label: 'American English',
    speechLanguageCode: 'en-US',
    promptRule: 'Speak with natural American English pronunciation and inflection.',
  },
  {
    id: 'en-GB',
    label: 'British English',
    speechLanguageCode: 'en-GB',
    promptRule:
      'Speak with authentic, articulate British English pronunciation, cadence, and phrasing.',
  },
  {
    id: 'en-AU',
    label: 'Australian English',
    speechLanguageCode: 'en-AU',
    promptRule: 'Speak with natural Australian English pronunciation and warm inflection.',
  },
  {
    id: 'en-NG',
    label: 'Nigerian / West African English',
    speechLanguageCode: 'en-US',
    promptRule:
      'Speak in clear, cultured Nigerian / West African English cadence and warmth while keeping every word strictly in standard English.',
  },
] as const;

export function sanitizeCustomPersonaNote(raw?: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 320);
}

export function normalizeUserVoicePersona(
  raw?: Partial<Record<string, any>> | null,
  fallbackEnvVoice?: string
): UserVoicePersona {
  const envClean = String(fallbackEnvVoice || process.env.GEMINI_LIVE_VOICE || 'Aoede').trim();
  const defaultOption =
    GEMINI_VOICE_CATALOG.find((v) => v.id.toLowerCase() === envClean.toLowerCase()) ||
    GEMINI_VOICE_CATALOG[0]!;

  const requestedVoiceStr = String(raw?.voiceName || '').trim().toLowerCase();
  const requestedGenderStr = String(raw?.gender || '').trim().toLowerCase();

  let matchedVoice = GEMINI_VOICE_CATALOG.find(
    (v) => v.id.toLowerCase() === requestedVoiceStr
  );

  if (!matchedVoice && (requestedGenderStr === 'masculine' || requestedGenderStr === 'male')) {
    matchedVoice = GEMINI_VOICE_CATALOG.find((v) => v.id === 'Charon')!;
  } else if (
    !matchedVoice &&
    (requestedGenderStr === 'feminine' || requestedGenderStr === 'female')
  ) {
    matchedVoice = GEMINI_VOICE_CATALOG.find((v) => v.id === 'Aoede')!;
  }

  const finalVoice = matchedVoice || defaultOption;

  const rawDiction = String(raw?.dictionStyle || raw?.diction || '').trim().toLowerCase();
  const matchedDiction =
    DICTION_STYLES.find(
      (d) =>
        d.id === rawDiction ||
        (rawDiction.length > 0 && d.label.toLowerCase().includes(rawDiction))
    ) || DICTION_STYLES[0]!;

  const rawAccent = String(raw?.accentLocale || '').trim();
  const matchedAccent =
    ACCENT_LOCALES.find(
      (a) =>
        a.id.toLowerCase() === rawAccent.toLowerCase() ||
        (rawAccent.length > 0 && a.label.toLowerCase().includes(rawAccent.toLowerCase()))
    ) || ACCENT_LOCALES[0]!;

  return {
    voiceName: finalVoice.id,
    gender: finalVoice.gender,
    dictionStyle: matchedDiction.id,
    accentLocale: matchedAccent.id,
    speechLanguageCode: matchedAccent.speechLanguageCode,
    customPersona: sanitizeCustomPersonaNote(raw?.customPersona),
  };
}

export function buildVoiceDictionPromptDirective(persona: UserVoicePersona): string {
  const voiceMeta =
    GEMINI_VOICE_CATALOG.find((v) => v.id === persona.voiceName) || GEMINI_VOICE_CATALOG[0]!;
  const dictionMeta =
    DICTION_STYLES.find((d) => d.id === persona.dictionStyle) || DICTION_STYLES[0]!;
  const accentMeta =
    ACCENT_LOCALES.find((a) => a.id === persona.accentLocale) || ACCENT_LOCALES[0]!;

  const lines: string[] = [
    `Voice: ${voiceMeta.label} (${voiceMeta.gender}, ${voiceMeta.tagline.toLowerCase()}). ${dictionMeta.promptRule} ${accentMeta.promptRule}`,
  ];

  if (persona.customPersona) {
    lines.push(`Style note: "${persona.customPersona}"`);
  }

  return lines.join(' ');
}

export function getVoicePersonaCatalog() {
  return {
    voices: GEMINI_VOICE_CATALOG,
    dictions: DICTION_STYLES,
    accents: ACCENT_LOCALES,
  };
}
