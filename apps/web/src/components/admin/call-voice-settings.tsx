"use client";

import { Megaphone } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Popover } from "@/components/ui/popover";
import type { CallVoice } from "@/hooks/use-call-voice";
import { DEFAULT_VOICE_SETTINGS, SAMPLE_ANNOUNCEMENT } from "@/lib/speech/call-voice";

/**
 * How court calls sound on this device: voice, speed, volume and spelling of hard words. A chip
 * for the desk's tool row that opens the settings, so it never changes the page's height.
 */
export function CallVoiceSettings({ voice }: { voice: CallVoice }) {
  const { settings, update, voices, chosen, hasIndonesianVoice } = voice;
  return (
    <Popover
      label="Suara pengumuman"
      tone={hasIndonesianVoice ? "neutral" : "warning"}
      className="min-w-0"
      trigger={
        <>
          <Megaphone aria-hidden="true" className="size-4 shrink-0" />
          <span className="shrink-0">Suara</span>
          <span className="min-w-0 truncate text-xs font-normal text-slate-500">
            {chosen ? chosen.name : "bawaan perangkat"} · {settings.rate.toFixed(2)}
          </span>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-xs text-slate-600">
          Pengaturan ini hanya berlaku di perangkat ini. Suara yang tersedia bergantung pada browser dan sistem operasi
          perangkat. Tanda &quot;/&quot; pada nama pasangan dibaca &quot;dan&quot;, dan angka seperti 07 dibaca
          &quot;nol tujuh&quot;.
        </p>

        {!hasIndonesianVoice ? (
          <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
            Tidak ditemukan suara bahasa Indonesia di perangkat ini, jadi pengumuman dibacakan dengan suara bahasa lain
            dan pelafalannya bisa kurang jelas. Coba buka halaman ini di Microsoft Edge (biasanya punya suara Indonesia
            &quot;Natural&quot;), atau tambahkan suara Indonesia di pengaturan bahasa dan ucapan sistem operasi, lalu
            muat ulang halaman.
          </p>
        ) : null}

        <label className="block space-y-1 text-sm">
          <span className="font-medium text-slate-900">Suara</span>
          <select
            className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
            value={settings.voiceURI ?? ""}
            disabled={!hasIndonesianVoice}
            onChange={(event) => update({ voiceURI: event.target.value === "" ? null : event.target.value })}
          >
            <option value="">Otomatis (yang terbaik di perangkat ini)</option>
            {voices.map((option) => (
              <option key={option.voiceURI} value={option.voiceURI}>
                {option.name} ({option.lang})
              </option>
            ))}
          </select>
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-1 text-sm">
            <span className="font-medium text-slate-900">
              Kecepatan <span className="font-normal text-slate-500">{settings.rate.toFixed(2)}</span>
            </span>
            <input
              type="range"
              className="w-full"
              min={0.6}
              max={1.3}
              step={0.05}
              value={settings.rate}
              onChange={(event) => update({ rate: Number(event.target.value) })}
            />
            <span className="flex justify-between text-xs text-slate-500">
              <span>lebih lambat</span>
              <span>lebih cepat</span>
            </span>
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium text-slate-900">
              Volume <span className="font-normal text-slate-500">{Math.round(settings.volume * 100)}%</span>
            </span>
            <input
              type="range"
              className="w-full"
              min={0.3}
              max={1}
              step={0.05}
              value={settings.volume}
              onChange={(event) => update({ volume: Number(event.target.value) })}
            />
          </label>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => voice.speak(SAMPLE_ANNOUNCEMENT)}>
            <Megaphone aria-hidden="true" className="size-4" />
            Coba suara
          </Button>
          <Button size="sm" variant="outline" className="bg-white" onClick={() => update(DEFAULT_VOICE_SETTINGS)}>
            Kembalikan bawaan
          </Button>
        </div>
      </div>
    </Popover>
  );
}
