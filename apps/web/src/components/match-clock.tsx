"use client";

import { Timer } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";

/** "7:05" under an hour, "1:02:10" from then on — how BWF scoreboards show match time. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const two = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds)}` : `${minutes}:${two(seconds)}`;
}

/**
 * Match duration, counted from the moment the match was started (like the BWF match clock):
 * running while it is played, frozen at the result once it is over. Nothing before it starts.
 */
export function MatchClock({
  startedAt,
  endedAt,
  className,
  bare = false,
}: {
  startedAt: string | null | undefined;
  endedAt?: string | null;
  className?: string;
  /** Only the time, without the stopwatch icon (a scoreboard has its own look). */
  bare?: boolean;
}) {
  const start = startedAt ? Date.parse(startedAt) : NaN;
  const end = endedAt ? Date.parse(endedAt) : NaN;
  const running = Number.isFinite(start) && !Number.isFinite(end);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  if (!Number.isFinite(start)) return null;
  const elapsed = (Number.isFinite(end) ? end : now) - start;
  return (
    <span
      role="timer"
      // A running clock is a second further on in the browser than in the server's HTML.
      suppressHydrationWarning
      aria-label={`Durasi pertandingan ${formatDuration(elapsed)}`}
      className={cn("inline-flex items-center gap-1 font-semibold tabular-nums", className)}
    >
      {bare ? null : <Timer aria-hidden="true" className="size-3.5 shrink-0" />}
      {formatDuration(elapsed)}
    </span>
  );
}
