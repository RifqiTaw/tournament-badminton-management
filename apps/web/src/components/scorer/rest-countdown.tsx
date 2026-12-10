"use client";

import { Timer } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";

export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** Seconds left, counted from when the component appears. */
export function useCountdown(seconds: number): number {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    const started = Date.now();
    const tick = setInterval(() => {
      const next = Math.max(0, seconds - Math.floor((Date.now() - started) / 1000));
      setLeft(next);
      if (next === 0) clearInterval(tick);
    }, 250);
    return () => clearInterval(tick);
  }, [seconds]);
  return left;
}

/**
 * A rest the referee times: the interval within a game, or the break between games.
 * Counts from when it appears; a mount starts it, so key it by the moment it belongs to.
 */
export function RestCountdown({
  title,
  seconds,
  note,
  className,
}: {
  title: string;
  seconds: number;
  /** A line under the clock, e.g. that the players change ends. */
  note?: string;
  className?: string;
}) {
  const left = useCountdown(seconds);
  const over = left === 0;
  return (
    <div
      role="status"
      className={cn(
        "flex items-center gap-3 rounded-2xl border-2 px-4 py-2",
        over ? "border-red-300 bg-red-50 text-red-900" : "border-amber-300 bg-amber-50 text-amber-950",
        className,
      )}
    >
      <Timer aria-hidden="true" className="size-6 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-black uppercase tracking-wide">{title}</p>
        {note ? <p className="text-xs font-semibold">{note}</p> : null}
      </div>
      <p className="text-right text-2xl font-black tabular-nums" aria-label={over ? "Waktu habis" : `Sisa ${left} detik`}>
        {over ? <span className="text-sm">Waktu habis · lanjutkan</span> : clock(left)}
      </p>
    </div>
  );
}
