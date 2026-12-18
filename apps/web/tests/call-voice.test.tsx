import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CallVoiceSettings } from '@/components/admin/call-voice-settings';
import { useCallVoice } from '@/hooks/use-call-voice';
import { loadVoiceSettings, pickVoice, SAMPLE_ANNOUNCEMENT, speechText } from '@/lib/speech/call-voice';

const voice = (voiceURI: string, name: string, lang = 'id-ID') => ({ voiceURI, name, lang });
const english = voice('en', 'Microsoft David', 'en-US');
const plain = voice('plain', 'Indonesian Compact');
const online = voice('online', 'Google Bahasa Indonesia');
const natural = voice('natural', 'Microsoft Gadis Online (Natural) - Indonesian (Indonesia)');

describe('what is read out', () => {
  it('joins pair names with "dan", turns separators into pauses and spells out numbers like 07', () => {
    expect(speechText('Grup 07 · Putaran 1: Kadek / Komang melawan Eko/Suta. Silakan menuju Lapangan 10')).toBe(
      'Grup nol tujuh, Putaran 1: Kadek dan Komang melawan Eko dan Suta. Silakan menuju Lapangan 10.',
    );
  });

  it('leaves other numbers and words alone, and always ends the sentence', () => {
    expect(speechText('Putaran 10 Lapangan 2 Grup A')).toBe('Putaran 10 Lapangan 2 Grup A.');
    expect(speechText('Silakan menuju Lapangan 1!')).toBe('Silakan menuju Lapangan 1!');
  });
});

describe('which voice reads', () => {
  it('uses the one picked, else the best Indonesian one (Natural, then online), else the browser default', () => {
    const all = [english, plain, online, natural];
    expect(pickVoice(all, 'plain')).toBe(plain);
    expect(pickVoice(all, null)).toBe(natural);
    expect(pickVoice(all, 'gone')).toBe(natural);
    expect(pickVoice([english, plain, online], null)).toBe(online);
    expect(pickVoice([english], null)).toBeNull();
  });
});

describe('settings kept on this device', () => {
  beforeEach(() => window.localStorage.clear());

  it('falls back to the defaults for anything unreadable and keeps values in range', () => {
    expect(loadVoiceSettings()).toMatchObject({ voiceURI: null, rate: 0.9, volume: 1 });
    window.localStorage.setItem('call-voice.v1', '{broken');
    expect(loadVoiceSettings().rate).toBe(0.9);
    // Settings saved by an earlier version (with a dictionary) still load.
    window.localStorage.setItem('call-voice.v1', JSON.stringify({ voiceURI: 'natural', rate: 9, volume: -3, dictionary: 'A = B' }));
    expect(loadVoiceSettings()).toEqual({ voiceURI: 'natural', rate: 1.3, volume: 0.3 });
  });
});

function Panel() {
  return <CallVoiceSettings voice={useCallVoice()} />;
}

describe('voice settings panel', () => {
  const speak = vi.fn();

  beforeEach(() => {
    window.localStorage.clear();
    speak.mockReset();
    vi.stubGlobal('SpeechSynthesisUtterance', class { lang = ''; rate = 1; volume = 1; voice: unknown = null; constructor(public text: string) {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  const stubVoices = (voices: unknown[]) => vi.stubGlobal('speechSynthesis', { cancel: vi.fn(), speak, getVoices: () => voices });

  it('lets the desk pick a voice, speed and volume, tries them out and remembers them', () => {
    stubVoices([english, plain, natural]);
    render(<Panel />);
    fireEvent.click(screen.getByRole("button", { name: /^Suara/ }));

    fireEvent.change(screen.getByLabelText('Suara'), { target: { value: 'plain' } });
    fireEvent.change(screen.getByLabelText(/^Kecepatan/), { target: { value: '0.8' } });
    fireEvent.change(screen.getByLabelText(/^Volume/), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Coba suara' }));

    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak.mock.calls[0]![0]).toMatchObject({
      voice: plain,
      lang: 'id-ID',
      rate: 0.8,
      volume: 0.5,
      text: expect.stringContaining('Grup nol tujuh, Putaran 1 nomor 1: Kadek dan Komang melawan Eko dan Suta.'),
    });
    expect(JSON.parse(window.localStorage.getItem('call-voice.v1')!)).toMatchObject({ voiceURI: 'plain', rate: 0.8, volume: 0.5 });
    // Only Indonesian voices are offered.
    expect(screen.queryByRole('option', { name: /Microsoft David/ })).not.toBeInTheDocument();
  });

  it('warns when the device has no Indonesian voice, and goes back to the defaults on request', () => {
    stubVoices([english]);
    render(<Panel />);
    fireEvent.click(screen.getByRole("button", { name: /^Suara/ }));
    expect(screen.getByRole('status')).toHaveTextContent('Tidak ditemukan suara bahasa Indonesia');
    expect(screen.getByLabelText('Suara')).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/^Kecepatan/), { target: { value: '1.2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Kembalikan bawaan' }));
    expect(JSON.parse(window.localStorage.getItem('call-voice.v1')!)).toMatchObject({ rate: 0.9, voiceURI: null });
    expect(SAMPLE_ANNOUNCEMENT).toContain('Kadek / Komang');
  });
});
