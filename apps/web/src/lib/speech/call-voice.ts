/**
 * Reading court calls aloud, with the browser's own speech (`speechSynthesis`): which
 * voice, how fast, and how the text is turned into something a voice reads clearly.
 */

export interface VoiceSettings {
  /** A voice picked on this device; null lets the best Indonesian voice be chosen. */
  voiceURI: string | null;
  /** 0.6 (slow) to 1.3 (fast). A little under normal is clearer in a noisy hall. */
  rate: number;
  volume: number;
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  voiceURI: null,
  rate: 0.9,
  volume: 1,
};

const STORAGE_KEY = 'call-voice.v1';

const clamp = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

/** What this device remembers; anything unreadable falls back to the defaults. */
export function loadVoiceSettings(): VoiceSettings {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (typeof stored !== 'object' || stored === null) return DEFAULT_VOICE_SETTINGS;
    const value = stored as Record<string, unknown>;
    return {
      voiceURI: typeof value.voiceURI === 'string' ? value.voiceURI : null,
      rate: clamp(value.rate, 0.6, 1.3, DEFAULT_VOICE_SETTINGS.rate),
      volume: clamp(value.volume, 0.3, 1, DEFAULT_VOICE_SETTINGS.volume),
    };
  } catch {
    return DEFAULT_VOICE_SETTINGS;
  }
}

export function saveVoiceSettings(settings: VoiceSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // The settings still apply until the page is closed.
  }
}

const DIGITS = ['nol', 'satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan'];

/**
 * The announcement as a voice should read it: team names joined with "dan" (a "/" is read
 * out as "garis miring"), separators as pauses, and numbers like "07" spelled out ("nol
 * tujuh").
 */
export function speechText(text: string): string {
  const result = text
    .replace(/\s*\/\s*/g, ' dan ')
    .replace(/\s*[·•|]\s*/g, ', ')
    .replace(/(?<![\p{L}\p{N}])0\d+(?![\p{L}\p{N}])/gu, (number) => [...number].map((digit) => DIGITS[Number(digit)]).join(' '))
    .replace(/\s+/g, ' ')
    .trim();
  return /[.!?]$/.test(result) ? result : `${result}.`;
}

const isIndonesian = (voice: { lang: string }) => /^(id|in)([-_]|$)/i.test(voice.lang);

/** The Indonesian voices of this device, the likely best first (names like "Natural" or "Online"). */
export function indonesianVoices<T extends { lang: string; name: string }>(voices: readonly T[]): T[] {
  const rank = (voice: T) => (/natural/i.test(voice.name) ? 0 : /online|google/i.test(voice.name) ? 1 : 2);
  return voices.filter(isIndonesian).sort((a, b) => rank(a) - rank(b));
}

/** The voice to read with: the one picked, else the best Indonesian one, else none (the browser's default). */
export function pickVoice<T extends { lang: string; name: string; voiceURI: string }>(voices: readonly T[], voiceURI: string | null): T | null {
  const indonesian = indonesianVoices(voices);
  return indonesian.find((voice) => voice.voiceURI === voiceURI) ?? indonesian[0] ?? null;
}

export const SAMPLE_ANNOUNCEMENT =
  'Panggilan pertandingan Kelas B, Grup 07 · Putaran 1 nomor 1: Kadek / Komang melawan Eko / Suta. Silakan menuju Lapangan 1.';
