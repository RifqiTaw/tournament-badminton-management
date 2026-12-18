"use client";

import {
  PUBLIC_LIVE_SLOW_SECONDS,
  type PublicLiveMode,
  type PublicLiveState,
} from "@tournament/contracts";
import { CirclePause, Gauge, Radio } from "lucide-react";
import { useEffect, useState } from "react";

import { Feedback, errorMessage } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Popover } from "@/components/ui/popover";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import { cn } from "@/lib/utils";

const MODES: {
  mode: PublicLiveMode;
  label: string;
  icon: typeof Radio;
  done: string;
}[] = [
  {
    mode: "NORMAL",
    label: "Normal",
    icon: Radio,
    done: "Skor live penonton kembali normal.",
  },
  {
    mode: "SLOW",
    label: "Hemat",
    icon: Gauge,
    done: `Skor live penonton diperlambat (tiap ${PUBLIC_LIVE_SLOW_SECONDS} detik).`,
  },
  {
    mode: "PAUSED",
    label: "Hentikan",
    icon: CirclePause,
    done: "Skor live penonton dihentikan sementara.",
  },
];

const DURATIONS: { value: "" | "15" | "30" | "60"; label: string }[] = [
  { value: "", label: "sampai dibuka lagi" },
  { value: "15", label: "15 menit" },
  { value: "30", label: "30 menit" },
  { value: "60", label: "60 menit" },
];

/** What viewers get, in words. */
export function describePublicLive(state: PublicLiveState): string {
  if (state.effectiveMode === "PAUSED")
    return "Dihentikan: skor pertandingan yang sedang berjalan disembunyikan dari penonton. Jadwal, bagan, dan hasil yang sudah selesai tetap bisa dibuka.";
  if (state.effectiveMode === "SLOW")
    return `Hemat: skor penonton diperbarui tiap ${PUBLIC_LIVE_SLOW_SECONDS} detik.`;
  return "Normal: skor penonton diperbarui otomatis tiap beberapa detik.";
}

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * The organisers' emergency switch for public live scores. Viewers are slowed down or
 * paused so the server stays free for the referees, the desk and the court monitors,
 * which are never affected.
 */
export function PublicLiveSwitch({
  tournamentId,
  className,
  variant = "card",
}: {
  tournamentId: string;
  className?: string;
  /** "chip" is a compact button for a tool row that opens the same controls in a popover. */
  variant?: "card" | "chip";
}) {
  const { api } = useAuth();
  const resource = useAdminResource(
    () => adminApi.publicLive.get(api, tournamentId),
    [api, tournamentId],
  );
  const mutation = useAdminMutation();
  const [duration, setDuration] =
    useState<(typeof DURATIONS)[number]["value"]>("");
  const state = resource.data;
  const { reload, setData } = resource;

  // Show the automatic return to normal when it happens.
  const until = state?.until ?? null;
  useEffect(() => {
    if (until === null) return;
    const wait = Date.parse(until) - Date.now();
    if (wait > 2_147_000_000) return;
    const timer = setTimeout(() => void reload(), Math.max(0, wait) + 1_000);
    return () => clearTimeout(timer);
  }, [until, reload]);

  async function choose(mode: PublicLiveMode) {
    const minutes =
      mode === "NORMAL" || duration === ""
        ? null
        : (Number(duration) as 15 | 30 | 60);
    const done = MODES.find((entry) => entry.mode === mode)!.done;
    const result = await mutation.run(
      () => adminApi.publicLive.update(api, tournamentId, { mode, minutes }),
      done,
    );
    if (result) setData(result);
  }

  const effective = state?.effectiveMode ?? "NORMAL";
  const controls = (
    <div className="space-y-3">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold text-slate-950">
          Saklar darurat skor live penonton
        </h2>
        <p className="text-xs text-slate-600">
          Kalau server kewalahan, perlambat atau hentikan skor live untuk
          penonton. Wasit, meja, monitor lapangan, dan admin tidak
          terpengaruh.
        </p>
      </div>

      {state ? (
        <div role="status" className="space-y-1 text-sm">
          <p className="font-medium text-slate-900">
            {describePublicLive(state)}
          </p>
          {state.mode !== "NORMAL" && state.until ? (
            <p className="text-xs text-slate-600">
              Kembali normal otomatis pukul {clock(state.until)}.
            </p>
          ) : null}
          {state.serverMode !== "NORMAL" ? (
            <p className="text-xs text-slate-600">
              Pemilik server sedang{" "}
              {state.serverMode === "PAUSED"
                ? "menghentikan"
                : "memperlambat"}{" "}
              skor live untuk semua turnamen (pengaturan{" "}
              <code>PUBLIC_LIVE_MODE</code>). Saklar di sini tidak bisa
              melonggarkannya.
            </p>
          ) : null}
        </div>
      ) : resource.error ? (
        <p className="text-sm text-red-700">{errorMessage(resource.error)}</p>
      ) : (
        <p className="text-sm text-slate-500">Memuat…</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div
          role="group"
          aria-label="Skor live penonton"
          className="flex flex-wrap gap-2"
        >
          {MODES.map(({ mode, label, icon: Icon }) => {
            const current = state?.mode === mode;
            return (
              <Button
                key={mode}
                size="sm"
                variant={current ? "default" : "outline"}
                aria-pressed={current}
                disabled={!state || mutation.pending}
                className={cn(
                  !current && "bg-white",
                  current &&
                    mode === "PAUSED" &&
                    "bg-red-700 hover:bg-red-800",
                )}
                onClick={() => void choose(mode)}
              >
                <Icon aria-hidden="true" className="size-4" />
                {label}
              </Button>
            );
          })}
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-600">
          Selama
          <select
            className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-900"
            value={duration}
            onChange={(event) =>
              setDuration(event.target.value as typeof duration)
            }
          >
            {DURATIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Feedback error={mutation.error} />
    </div>
  );

  if (variant === "chip") {
    const ModeIcon = MODES.find((entry) => entry.mode === effective)!.icon;
    return (
      <Popover
        label="Saklar darurat skor live penonton"
        tone={effective === "PAUSED" ? "danger" : effective === "SLOW" ? "warning" : "neutral"}
        className={className}
        trigger={
          <>
            <ModeIcon aria-hidden="true" className="size-4 shrink-0" />
            <span className="shrink-0">Skor live penonton</span>
            <span className="text-xs font-semibold">
              {state ? MODES.find((entry) => entry.mode === effective)!.label : "…"}
            </span>
          </>
        }
      >
        {controls}
      </Popover>
    );
  }

  return (
    <Card
      className={cn(
        "rounded-2xl shadow-sm",
        effective === "PAUSED" && "border-red-300 bg-red-50/60",
        effective === "SLOW" && "border-amber-300 bg-amber-50/60",
        className,
      )}
    >
      <CardContent className="p-4">{controls}</CardContent>
    </Card>
  );}
