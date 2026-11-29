"use client";

import { CheckCircle2, CloudOff, Minus, Plus } from "lucide-react";

import { Shuttlecock } from "@/components/public/court-art";
import { useShuttleCount } from "@/hooks/use-shuttle-count";
import { cn } from "@/lib/utils";

/**
 * Shuttles used in the match: the referee taps once for every new shuttle. Past the free
 * ones the card turns amber, so the referee can tell the players there is one to pay.
 * One slim row: the count on the left, two small buttons on the right.
 */
export function ShuttleCounter({ matchId, live }: { matchId: string; live: boolean }) {
  const shuttles = useShuttleCount(matchId, live);
  if (!shuttles.enabled) return null;
  const paid = Math.max(0, shuttles.count - shuttles.freePerMatch);
  const locked = shuttles.verified;
  return (
    <section
      aria-label="Kok"
      className={cn(
        "rounded-2xl border px-3 py-2",
        paid > 0 ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-white",
      )}
    >
      <div className="flex items-center gap-2">
        <Shuttlecock className={cn("size-5 shrink-0", paid > 0 ? "text-amber-600" : "text-slate-500")} />
        <div className="min-w-0 flex-1" role="status">
          <p className="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold text-slate-700">
            <span>
              Kok <span className="text-xl font-black tabular-nums text-slate-950">{shuttles.count}</span>
            </span>
            {paid > 0 ? <span className="text-xs font-bold text-amber-800">{paid} berbayar</span> : null}
          </p>
          <p className="text-xs text-slate-500">Gratis {shuttles.freePerMatch} per partai</p>
        </div>
        {locked ? null : (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              aria-label="Kurangi kok"
              disabled={shuttles.count <= 1}
              onClick={shuttles.remove}
              className="grid size-10 place-items-center rounded-xl border border-slate-300 bg-white text-slate-700 active:scale-95 disabled:opacity-40"
            >
              <Minus aria-hidden="true" className="size-4" />
            </button>
            <button
              type="button"
              aria-label="Tambah kok"
              onClick={shuttles.add}
              className="flex h-10 items-center gap-1 rounded-xl bg-slate-900 px-3 text-sm font-semibold text-white active:scale-95"
            >
              <Plus aria-hidden="true" className="size-4" />
              Ganti kok
            </button>
          </div>
        )}
      </div>
      {locked ? (
        <p className="mt-1 flex items-center gap-1 text-xs text-brand-800">
          <CheckCircle2 aria-hidden="true" className="size-3.5" />
          Sudah divalidasi meja
        </p>
      ) : shuttles.pending ? (
        <p className="mt-1 flex items-center gap-1 text-xs text-slate-500">
          <CloudOff aria-hidden="true" className="size-3.5" />
          Belum terkirim
        </p>
      ) : null}
      {shuttles.error && !shuttles.pending ? <p className="mt-1 text-xs text-red-700">{shuttles.error}</p> : null}
    </section>
  );
}
