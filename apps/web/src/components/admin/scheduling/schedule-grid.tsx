"use client";

import { LayoutGrid, List, Lock } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/states";
import { clockOfMinute, dayKey, formatClock, formatDayKey, minuteOfDay } from "@/lib/schedule-time";
import { cn } from "@/lib/utils";

/** One booking drawn on the board: a live booking or a draft's proposal. */
export interface GridItem {
  readonly id: string;
  readonly courtId: string;
  readonly start: string;
  readonly durationMinutes: number;
  /** e.g. "#12 · MD" */
  readonly title: string;
  /** e.g. "Putaran 1 · Alpha vs Bravo" */
  readonly detail: string;
  readonly locked?: boolean;
  /** Visual tone. `draft` is dashed, `muted` is a finished or cancelled match. */
  readonly tone?: "current" | "draft" | "changed" | "conflict" | "muted";
  /** A short badge, e.g. the draft classification. */
  readonly badge?: string;
  /** Extra screen-reader text (status, previous booking). */
  readonly note?: string;
}

export interface GridCourt {
  readonly id: string;
  readonly name: string;
  readonly unavailable?: boolean;
}

export interface GridWindow {
  readonly startsAt: string;
  readonly endsAt: string;
  readonly label: string;
}

const PX_PER_MINUTE = 1.6;

const TONE: Record<NonNullable<GridItem["tone"]>, string> = {
  current: "border-brand-300 bg-brand-50 text-brand-950",
  draft: "border-dashed border-sky-400 bg-sky-50 text-sky-950",
  changed: "border-dashed border-amber-400 bg-amber-50 text-amber-950",
  conflict: "border-red-400 bg-red-50 text-red-950",
  muted: "border-slate-200 bg-slate-100 text-slate-500",
};

function preferredView(): "grid" | "list" {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "grid";
  return window.matchMedia("(max-width: 767px)").matches ? "list" : "grid";
}

/**
 * Courts as columns, tournament-local time as rows, one day at a time. Each card is as
 * tall as its own booking, so ties, relays and different category durations read at
 * their real length. Everything is reachable by keyboard: cards are buttons in time
 * order within their court, and a list view (the default on small screens) carries
 * the same information as a table.
 */
export function ScheduleGrid({
  label,
  courts,
  items,
  windows,
  timeZone,
  onSelect,
}: {
  label: string;
  courts: readonly GridCourt[];
  items: readonly GridItem[];
  windows: readonly GridWindow[];
  timeZone: string;
  onSelect?: (id: string) => void;
}) {
  const [view, setView] = useState<"grid" | "list">("grid");
  useEffect(() => setView(preferredView()), []);

  const days = useMemo(() => {
    const keys = new Set<string>();
    for (const window of windows) keys.add(dayKey(window.startsAt, timeZone));
    for (const item of items) keys.add(dayKey(item.start, timeZone));
    return [...keys].sort();
  }, [items, windows, timeZone]);
  const firstWithItems = useMemo(() => days.find((key) => items.some((item) => dayKey(item.start, timeZone) === key)) ?? days[0], [days, items, timeZone]);
  const [selectedDay, setSelectedDay] = useState<string | undefined>(undefined);
  const day = selectedDay !== undefined && days.includes(selectedDay) ? selectedDay : firstWithItems;

  const dayItems = useMemo(() => (day === undefined ? [] : items.filter((item) => dayKey(item.start, timeZone) === day).sort((left, right) => Date.parse(left.start) - Date.parse(right.start) || left.title.localeCompare(right.title))), [items, day, timeZone]);
  const dayWindows = useMemo(() => (day === undefined ? [] : windows.filter((window) => dayKey(window.startsAt, timeZone) === day)), [windows, day, timeZone]);
  const range = useMemo(() => {
    const starts = [...dayWindows.map((window) => minuteOfDay(window.startsAt, timeZone)), ...dayItems.map((item) => minuteOfDay(item.start, timeZone))];
    const ends = [
      ...dayWindows.map((window) => (dayKey(window.endsAt, timeZone) === day ? minuteOfDay(window.endsAt, timeZone) : 24 * 60)),
      ...dayItems.map((item) => Math.min(24 * 60, minuteOfDay(item.start, timeZone) + item.durationMinutes)),
    ];
    if (starts.length === 0) return { from: 8 * 60, to: 18 * 60 };
    return { from: Math.floor(Math.min(...starts) / 60) * 60, to: Math.min(24 * 60, Math.ceil(Math.max(...ends) / 60) * 60) };
  }, [dayWindows, dayItems, timeZone, day]);
  const courtName = useMemo(() => new Map(courts.map((court) => [court.id, court.name])), [courts]);

  if (days.length === 0 || day === undefined) {
    return <EmptyState title="Belum ada jadwal" description="Belum ada sesi maupun pertandingan yang berjadwal untuk ditampilkan." />;
  }

  const height = (range.to - range.from) * PX_PER_MINUTE;
  const describe = (item: GridItem) => {
    const end = new Date(Date.parse(item.start) + item.durationMinutes * 60_000).toISOString();
    return [item.title, item.detail, courtName.get(item.courtId) ?? "Lapangan", `${formatClock(item.start, timeZone)}–${formatClock(end, timeZone)}`, `${item.durationMinutes} menit`, item.badge, item.locked ? "jadwal dikunci" : null, item.note].filter(Boolean).join(", ");
  };

  return (
    <section aria-label={label} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
          Hari
          <select className="h-9 rounded-md border border-slate-300 bg-white px-2 text-sm" value={day} onChange={(event) => setSelectedDay(event.target.value)}>
            {days.map((key) => (
              <option key={key} value={key}>{formatDayKey(key)}</option>
            ))}
          </select>
        </label>
        <div className="ml-auto flex gap-1" role="group" aria-label="Tampilan jadwal">
          <Button size="sm" variant={view === "grid" ? "default" : "outline"} aria-pressed={view === "grid"} onClick={() => setView("grid")}>
            <LayoutGrid aria-hidden="true" className="size-4" /> Papan
          </Button>
          <Button size="sm" variant={view === "list" ? "default" : "outline"} aria-pressed={view === "list"} onClick={() => setView("list")}>
            <List aria-hidden="true" className="size-4" /> Daftar
          </Button>
        </div>
      </div>
      {dayWindows.length > 0 && (
        <p className="text-xs text-slate-600">
          Sesi: {dayWindows.map((window) => `${window.label} ${formatClock(window.startsAt, timeZone)}–${formatClock(window.endsAt, timeZone)}`).join(" · ")} · waktu {timeZone}
        </p>
      )}

      {view === "list" ? (
        dayItems.length === 0 ? (
          <EmptyState title="Tidak ada pertandingan di hari ini" />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">{`${label}, ${formatDayKey(day)}`}</caption>
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr><th scope="col" className="px-3 py-2">Waktu</th><th scope="col" className="px-3 py-2">Lapangan</th><th scope="col" className="px-3 py-2">Pertandingan</th><th scope="col" className="px-3 py-2">Keterangan</th></tr>
              </thead>
              <tbody>
                {dayItems.map((item) => {
                  const end = new Date(Date.parse(item.start) + item.durationMinutes * 60_000).toISOString();
                  return (
                    <tr key={item.id} className="border-t border-slate-100">
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums">{formatClock(item.start, timeZone)}–{formatClock(end, timeZone)}</td>
                      <td className="px-3 py-2">{courtName.get(item.courtId) ?? "-"}</td>
                      <td className="px-3 py-2">
                        {onSelect === undefined ? <span className="font-semibold">{item.title}</span> : <button type="button" className="font-semibold text-brand-800 underline-offset-2 hover:underline" aria-label={describe(item)} onClick={() => onSelect(item.id)}>{item.title}</button>}
                        <span className="block text-xs text-slate-600">{item.detail}</span>
                      </td>
                      <td className="px-3 py-2 text-xs">
                        {item.locked && <Badge className="mr-1 gap-1 bg-slate-800 text-white"><Lock aria-hidden="true" className="size-3" />Dikunci</Badge>}
                        {item.badge && <Badge className="mr-1">{item.badge}</Badge>}
                        {item.note}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white" data-testid="schedule-grid">
          <div className="flex min-w-max">
            <div aria-hidden="true" className="sticky left-0 z-10 w-14 shrink-0 border-r border-slate-200 bg-white">
              <div className="h-10 border-b border-slate-200" />
              <div className="relative" style={{ height }}>
                {Array.from({ length: Math.floor((range.to - range.from) / 30) + 1 }, (_, index) => range.from + index * 30).map((minute) => (
                  <span key={minute} className="absolute right-1 -translate-y-1/2 text-[10px] tabular-nums text-slate-500" style={{ top: (minute - range.from) * PX_PER_MINUTE }}>{clockOfMinute(minute)}</span>
                ))}
              </div>
            </div>
            {courts.map((court) => {
              const own = dayItems.filter((item) => item.courtId === court.id);
              return (
                <section key={court.id} aria-label={`${court.name}${court.unavailable ? " (ditutup)" : ""}`} className="w-44 shrink-0 border-r border-slate-100 last:border-r-0">
                  <h4 className={cn("flex h-10 items-center justify-center border-b border-slate-200 px-2 text-sm font-semibold", court.unavailable ? "bg-slate-100 text-slate-500" : "text-slate-800")}>{court.name}{court.unavailable ? " · ditutup" : ""}</h4>
                  <div className="relative" style={{ height }}>
                    {dayWindows.map((window) => {
                      const from = Math.max(range.from, minuteOfDay(window.startsAt, timeZone));
                      const to = dayKey(window.endsAt, timeZone) === day ? minuteOfDay(window.endsAt, timeZone) : range.to;
                      return <div key={`${window.startsAt}-${court.id}`} aria-hidden="true" className="absolute inset-x-0 bg-emerald-50/60" style={{ top: (from - range.from) * PX_PER_MINUTE, height: Math.max(0, to - from) * PX_PER_MINUTE }} />;
                    })}
                    {Array.from({ length: Math.floor((range.to - range.from) / 30) + 1 }, (_, index) => index * 30).map((offset) => (
                      <div key={offset} aria-hidden="true" className="absolute inset-x-0 border-t border-dashed border-slate-100" style={{ top: offset * PX_PER_MINUTE }} />
                    ))}
                    <ol className="contents">
                      {own.map((item) => {
                        const top = (minuteOfDay(item.start, timeZone) - range.from) * PX_PER_MINUTE;
                        const card = (
                          <>
                            <span className="flex items-center gap-1 font-semibold">
                              {item.locked && <Lock aria-hidden="true" className="size-3 shrink-0" />}
                              <span className="truncate">{item.title}</span>
                            </span>
                            <span className="block truncate text-[11px] opacity-80">{formatClock(item.start, timeZone)} · {item.durationMinutes} mnt{item.badge ? ` · ${item.badge}` : ""}</span>
                            <span className="block truncate text-[11px] opacity-80">{item.detail}</span>
                          </>
                        );
                        const className = cn("absolute inset-x-1 overflow-hidden rounded-md border px-2 py-1 text-left text-xs shadow-sm", TONE[item.tone ?? "current"]);
                        const style = { top, height: Math.max(item.durationMinutes * PX_PER_MINUTE - 2, 22) };
                        return (
                          <li key={item.id}>
                            {onSelect === undefined ? (
                              <div className={className} style={style} aria-label={describe(item)} role="note">{card}</div>
                            ) : (
                              <button type="button" className={cn(className, "focus-visible:z-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600")} style={style} aria-label={describe(item)} onClick={() => onSelect(item.id)}>{card}</button>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
