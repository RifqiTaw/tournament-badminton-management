"use client";

import { Clock3 } from "lucide-react";
import { useEffect, useState } from "react";

/** A live score older than this is worth explaining; rallies normally end well within it. */
const STALE_AFTER_MS = 60_000;

/**
 * Tells viewers a live score may be behind because it has not arrived from the court
 * for a while — the referee's phone keeps scoring offline and sends it when it can —
 * so a quiet card reads as "waiting", not as broken. Silent while scores flow.
 */
export function ScoreAge({ updatedAt, className = "" }: { updatedAt: string | null | undefined; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const at = updatedAt ? Date.parse(updatedAt) : NaN;
  if (!Number.isFinite(at) || now - at < STALE_AFTER_MS) return null;
  const minutes = Math.max(1, Math.round((now - at) / 60_000));
  return (
    <p role="status" className={`inline-flex items-center gap-1.5 text-xs text-amber-800 ${className}`}>
      <Clock3 aria-hidden="true" className="size-3.5 shrink-0" />
      Skor terakhir masuk {minutes} menit lalu · menunggu sinkron dari lapangan
    </p>
  );
}
