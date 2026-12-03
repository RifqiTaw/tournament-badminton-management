"use client";

import { Eye } from "lucide-react";
import { useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { useOptionalRealtime } from "@/components/realtime/realtime-provider";
import { adminApi } from "@/lib/api/admin";

/** How often the admin count is asked for; the public one is pushed. */
export const ADMIN_VIEWERS_INTERVAL_MS = 10_000;

function Pill({ count, className = "" }: { count: number; className?: string }) {
  const label = `${count.toLocaleString("id-ID")} menonton`;
  return (
    <span
      role="status"
      aria-label={`${count.toLocaleString("id-ID")} orang sedang membuka halaman turnamen ini`}
      title="Orang yang sedang membuka halaman publik turnamen ini (per tab, tanpa panitia, wasit, dan monitor)"
      className={`inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold tabular-nums text-slate-700 ${className}`}
    >
      <Eye aria-hidden="true" className="size-3.5 text-brand-700" />
      {label}
    </span>
  );
}

/**
 * The live number of people with the tournament's public pages open, pushed by the
 * realtime connection the page already holds. Hidden while it is not known (no
 * connection, or a host that serves the public by polling).
 */
export function PublicViewerCount({ tournamentId, className }: { tournamentId: string; className?: string }) {
  const realtime = useOptionalRealtime();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => realtime?.onViewers?.(tournamentId, setCount), [realtime, tournamentId]);
  if (count === null || count < 1) return null;
  return <Pill count={count} className={className} />;
}

/** The same number for the organiser, asked for every few seconds while the tab is shown. */
export function AdminViewerCount({ tournamentId, className }: { tournamentId: string; className?: string }) {
  const { api } = useAuth();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    const ask = async () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      try {
        const value = await adminApi.tournaments.viewers(api, tournamentId);
        if (active) setCount(value);
      } catch {
        // Keeps the last number; the next ask may succeed.
      }
    };
    void ask();
    const timer = setInterval(() => void ask(), ADMIN_VIEWERS_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [api, tournamentId]);
  if (count === null) return null;
  return <Pill count={count} className={className} />;
}
