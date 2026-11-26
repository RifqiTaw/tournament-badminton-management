"use client";

import { CirclePause, CloudOff, RefreshCw, ServerCrash, WifiOff } from "lucide-react";

import type { LiveProblem } from "@/hooks/use-live-matches";

const COPY: Record<LiveProblem, { title: string; body: string; icon: typeof WifiOff }> = {
  offline: {
    title: "Tidak ada koneksi internet",
    body: "Skor tidak diperbarui sampai perangkat Anda tersambung kembali.",
    icon: WifiOff,
  },
  unreachable: {
    title: "Server tidak bisa dihubungi",
    body: "Koneksi ke server terputus atau terlalu lambat. Skor akan dimuat ulang otomatis.",
    icon: CloudOff,
  },
  server: {
    title: "Server sedang bermasalah",
    body: "Skor mungkin tertinggal. Kami mencoba lagi otomatis.",
    icon: ServerCrash,
  },
  "rate-limited": {
    title: "Server sedang sibuk",
    body: "Terlalu banyak permintaan. Skor dimuat ulang otomatis sebentar lagi.",
    icon: ServerCrash,
  },
  paused: {
    title: "Skor live dihentikan sementara oleh panitia",
    body: "Supaya pertandingan di lapangan tetap lancar. Pantau skor di layar lapangan; halaman ini memeriksa lagi otomatis setiap menit.",
    icon: CirclePause,
  },
  disconnected: {
    title: "Live terputus, menyambung ulang…",
    body: "Skor tetap diperbarui otomatis setiap beberapa detik.",
    icon: RefreshCw,
  },
};

/** Says why live scores may be behind — the viewer's internet, or the server. */
export function LiveStatusNotice({
  problem,
  lastUpdated,
}: {
  problem: LiveProblem | null;
  lastUpdated: Date | null;
}) {
  if (problem === null) return null;
  const { title, body, icon: Icon } = COPY[problem];
  // A pause is the organisers' decision, not a fault: shown calmly, like a reconnect.
  const serious = problem !== "disconnected" && problem !== "paused";
  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex items-start gap-3 rounded-2xl border p-3 text-sm ${serious ? "border-amber-300 bg-amber-50 text-amber-950" : "border-slate-200 bg-slate-50 text-slate-700"}`}
    >
      <Icon
        aria-hidden="true"
        className={`mt-0.5 size-4 shrink-0 ${problem === "disconnected" ? "motion-safe:animate-spin" : ""}`}
      />
      <div className="min-w-0">
        <p className="font-semibold">{title}</p>
        <p className="mt-0.5 text-xs opacity-90">
          {body}
          {lastUpdated
            ? ` Terakhir diperbarui pukul ${lastUpdated.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}.`
            : null}
        </p>
      </div>
    </div>
  );
}
