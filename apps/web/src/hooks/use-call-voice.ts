'use client';

import { useCallback, useEffect, useState } from 'react';

import {
  DEFAULT_VOICE_SETTINGS,
  indonesianVoices,
  loadVoiceSettings,
  pickVoice,
  saveVoiceSettings,
  speechText,
  type VoiceSettings,
} from '@/lib/speech/call-voice';

/** Reads court calls aloud with this device's own voices and the settings kept on it. */
export function useCallVoice() {
  const [settings, setSettings] = useState<VoiceSettings>(DEFAULT_VOICE_SETTINGS);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);

  useEffect(() => {
    setSettings(loadVoiceSettings());
    const synth = typeof window === 'undefined' ? undefined : window.speechSynthesis;
    if (synth === undefined) return;
    // Browsers fill the voice list a moment after the page opens.
    const read = () => setVoices(synth.getVoices?.() ?? []);
    read();
    synth.addEventListener?.('voiceschanged', read);
    return () => synth.removeEventListener?.('voiceschanged', read);
  }, []);

  const update = useCallback((patch: Partial<VoiceSettings>) => {
    setSettings((current) => {
      const next = { ...current, ...patch };
      saveVoiceSettings(next);
      return next;
    });
  }, []);

  const speak = useCallback(
    (text: string) => {
      try {
        const synth = window.speechSynthesis;
        const utterance = new SpeechSynthesisUtterance(speechText(text));
        utterance.lang = 'id-ID';
        const voice = pickVoice(voices, settings.voiceURI);
        if (voice !== null) {
          utterance.voice = voice;
          utterance.lang = voice.lang;
        }
        utterance.rate = settings.rate;
        utterance.volume = settings.volume;
        synth.cancel();
        synth.speak(utterance);
      } catch {
        // Reading aloud is a convenience; the text stays on screen.
      }
    },
    [settings, voices],
  );

  const available = indonesianVoices(voices);
  return {
    settings,
    update,
    speak,
    /** This device's Indonesian voices, the likely best first. */
    voices: available,
    /** False until the browser has listed its voices (or when it has none in Indonesian). */
    hasIndonesianVoice: available.length > 0,
    /** The voice that will actually be used, if one was found. */
    chosen: pickVoice(voices, settings.voiceURI),
  };
}

export type CallVoice = ReturnType<typeof useCallVoice>;
