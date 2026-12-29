"use client";

import { useDeferredValue, useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { LiveStatusNotice } from "@/components/realtime/live-status-notice";
import { ScoreAge } from "@/components/realtime/score-age";
import { MatchClock } from "@/components/match-clock";
import { useLiveMatches } from "@/hooks/use-live-matches";
import { dateFormatter } from "@/lib/date-format";
import { matchStatusLabel } from "@/lib/labels";
import { liveScoreFields } from "@/lib/live-score";
import type { ServiceState } from "@tournament/contracts";
import { Shuttlecock } from "@/components/public/court-art";
import { SquadPlayers, type SquadPlayer } from "@/components/public/squad-players";
import {
  Activity,
  CalendarClock,
  Check,
  CircleCheck,
  CirclePlay,
  CircleX,
  LayoutGrid,
  List,
  Loader2,
  Search,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { EmptyState } from "@/components/ui/states";
import { sortSchedule, turnLabel, type Slotted } from "@/lib/schedule-slot";

const normalize = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("id-ID")
    .trim();

/** About two screens of matches: what a page shows first, before the rest of a long schedule. */
const FIRST_MATCHES = 24;

const MATCH_STATUS_STYLE = {
  SCHEDULED: {
    icon: CalendarClock,
    className: "border-amber-200 bg-amber-50 text-amber-900",
  },
  READY: {
    icon: CirclePlay,
    className: "border-sky-200 bg-sky-50 text-sky-800",
  },
  IN_PROGRESS: {
    icon: Activity,
    className:
      "border-brand-700 bg-brand-700 text-white shadow-sm shadow-brand-900/15",
  },
  COMPLETED: {
    icon: CircleCheck,
    className: "border-brand-200 bg-brand-50 text-brand-800",
  },
  CANCELLED: {
    icon: CircleX,
    className: "border-rose-200 bg-rose-50 text-rose-800",
  },
};

function MatchStatusBadge({
  status,
}: {
  status: keyof typeof matchStatusLabel;
}) {
  const { icon: Icon, className } = MATCH_STATUS_STYLE[status];
  return (
    <span
      className={`inline-flex min-h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 text-xs font-bold leading-4 ${className}`}
    >
      <Icon
        aria-hidden="true"
        className={`size-3.5 shrink-0 ${status === "IN_PROGRESS" ? "motion-safe:animate-pulse" : ""}`}
      />
      {matchStatusLabel[status]}
    </span>
  );
}

export function PublicMatchFilters({
  children,
  entries: serverEntries,
  courts,
  compact,
  categories = [],
  timezone = "UTC",
  slug = "",
}: {
  children: ReactNode;
  entries: {
    id: string;
    courtId: string | null;
    search: string;
    categoryId?: string;
    status?: keyof typeof matchStatusLabel;
    scheduledAt?: string | null;
    scheduledDay?: string | null;
    turn?: number | null;
    home?: string;
    away?: string;
    score?: string | null;
    result?: string | null;
    tieLabel?: string | null;
    round?: string;
    homePlayers?: { name: string; club: string | null }[];
    awayPlayers?: { name: string; club: string | null }[];
    /** A squad's players, shown under its name. */
    homeSquad?: SquadPlayer[];
    awaySquad?: SquadPlayer[];
    onCourt?: string[];
    servingId?: string | null;
    winner?: "home" | "away" | null;
    /** Points per game, in order; `live` marks the game being played now. */
    sets?: { home: number; away: number; live: boolean }[];
    serviceState?: ServiceState | null;
    revision?: number;
    updatedAt?: string | null;
    startedAt?: string | null;
    completedAt?: string | null;
  }[];
  categories?: { id: string; name: string }[];
  timezone?: string;
  slug?: string;
  courts: { id: string; name: string }[];
  compact: boolean;
}) {
  const id = useId();
  // Scores come straight from the browser (see useLiveMatches): a full server re-render
  // per rally would share the web server's one API rate-limit bucket among all viewers.
  const live = useLiveMatches({
    ids: serverEntries.map((entry) => entry.id),
    liveIds: serverEntries.flatMap((entry) => (entry.status === "IN_PROGRESS" ? [entry.id] : [])),
    subscriptions: [...new Set(serverEntries.flatMap((entry) => (entry.categoryId ? [entry.categoryId] : [])))].map(
      (categoryId) => ({ scope: "CATEGORY" as const, id: categoryId }),
    ),
    revisions: Object.fromEntries(serverEntries.flatMap((entry) => (entry.revision === undefined ? [] : [[entry.id, entry.revision]]))),
    slug: slug || undefined,
  });
  // A fetched match only wins while it is newer than what the server rendered.
  // The court comes along too: a match called to a court moves into that court's place.
  const entries = serverEntries.map((entry) => {
    const latest = live.matches[entry.id];
    const newest = latest && latest.revision > (entry.revision ?? -1) ? { ...entry, ...liveScoreFields(latest), courtId: latest.courtId } : entry;
    // Stopped by the organisers: the score already on screen goes too, without a reload.
    return live.problem === "paused" && newest.status === "IN_PROGRESS" ? { ...newest, score: null, sets: [], serviceState: null, servingId: null } : newest;
  });
  const dayKey = (value?: string | null) =>
    value && Number.isFinite(Date.parse(value))
      ? dateFormatter("en-CA", {
          timeZone: timezone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date(value))
      : "unscheduled";
  // A day given without a time still puts the match on that day.
  const dayOf = (entry: Slotted) => (entry.scheduledAt ? dayKey(entry.scheduledAt) : (entry.scheduledDay ?? "unscheduled"));
  const days = [
    ...new Set(entries.map(dayOf)),
  ].sort((a, b) =>
    a === "unscheduled" ? 1 : b === "unscheduled" ? -1 : a.localeCompare(b),
  );
  // Visitors come for today's matches: open on today (in the tournament's time zone)
  // when it has any, otherwise on every day.
  const today = dayKey(new Date().toISOString());
  const defaultDay = days.includes(today) ? today : "all";
  // Within one time, the courts in their set order (Court 1 first), as the hall reads
  // them; matches not called to a court yet come after, in order of play.
  const courtOrder = new Map(courts.map((court, index) => [court.id, index]));
  const byCourt = <T extends { courtId: string | null }>(list: T[]) =>
    list
      .map((entry, index) => ({ entry, index, court: entry.courtId === null ? Infinity : courtOrder.get(entry.courtId) ?? Infinity }))
      .sort((a, b) => a.court - b.court || a.index - b.index)
      .map(({ entry }) => entry);
  // Only worth saying while something is being played.
  const liveNotice = serverEntries.some((entry) => entry.status === "IN_PROGRESS") ? (
    <LiveStatusNotice problem={live.problem} lastUpdated={live.lastUpdated} />
  ) : null;
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [status, setStatus] = useState("all");
  const [day, setDay] = useState(defaultDay);
  const [view, setView] = useState<"list" | "grid">("list");
  // The controls answer at once; the list follows in the background. A long schedule
  // can take a moment to re-render on a phone, so say so instead of looking stuck.
  const shownQuery = useDeferredValue(query);
  const shownCategory = useDeferredValue(category);
  const shownStatus = useDeferredValue(status);
  const shownDay = useDeferredValue(day);
  const shownView = useDeferredValue(view);
  // A long schedule opens on its first matches; the rest follows right after, in the background.
  const showAll = useDeferredValue(true, false);
  let room = showAll ? Infinity : FIRST_MATCHES;
  const filtering =
    shownQuery !== query ||
    shownCategory !== category ||
    shownStatus !== status ||
    shownDay !== day ||
    shownView !== view;
  const dayLabel = (key: string) =>
    key === "unscheduled"
      ? "Belum dijadwalkan"
      : new Date(key + "T12:00:00Z").toLocaleDateString("id-ID", {
          weekday: "long",
          day: "numeric",
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        });
  const words = normalize(shownQuery).split(/\s+/).filter(Boolean);
  const visible = entries.flatMap((entry) => {
    const matchesStatus =
      shownStatus === "all" ||
      (shownStatus === "upcoming"
        ? entry.status === "SCHEDULED" || entry.status === "READY"
        : entry.status === shownStatus);
    return matchesStatus &&
      (shownCategory === "all" || entry.categoryId === shownCategory) &&
      // A match with no date has nothing to rule it out of today: finals are often called
      // to a court on the day without ever having been given a time.
      (shownDay === "all" || dayOf(entry) === shownDay || dayOf(entry) === "unscheduled") &&
      words.every((word) => normalize(entry.search).includes(word))
      ? [entry]
      : [];
  });
  const filterSelect = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    options: { value: string; label: string }[],
  ) => (
    <label className="block min-w-0">
      <span className="sr-only">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-10 w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50 px-2 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-brand-500"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
  if (compact) return <div className="space-y-3">{children}</div>;

  return (
    <div className="space-y-5">
      {liveNotice}
      <div className="space-y-2">
        <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm">
          <div className="grid items-center gap-2 lg:grid-cols-[minmax(200px,1.4fr)_minmax(0,2.5fr)]">
            <div className="relative">
              <label htmlFor={id + "-search"} className="sr-only">
                Cari pemain atau tim
              </label>
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-3 size-4 text-slate-400"
              />
              <Input
                id={id + "-search"}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Cari pemain, klub, kategori..."
                className="rounded-xl border-slate-200 pl-9 shadow-none"
              />
            </div>
            <div className="grid min-w-0 grid-cols-3 gap-2">
              {filterSelect("Hari pertandingan", day, setDay, [
                { value: "all", label: "Semua hari" },
                ...days.map((value) => ({ value, label: dayLabel(value) })),
              ])}
              {filterSelect("Kategori", category, setCategory, [
                { value: "all", label: "Semua kategori" },
                ...categories.map((item) => ({
                  value: item.id,
                  label: item.name,
                })),
              ])}
              {filterSelect("Status pertandingan", status, setStatus, [
                { value: "all", label: "Semua status" },
                { value: "IN_PROGRESS", label: "Berlangsung" },
                { value: "upcoming", label: "Akan datang" },
                { value: "COMPLETED", label: "Selesai" },
                { value: "CANCELLED", label: "Dibatalkan" },
              ])}
            </div>
          </div>
        </div>
        
        <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1">
          <p role="status" className="flex items-center gap-1.5 text-xs text-slate-500">
            {filtering ? (
              <>
                <Loader2 aria-hidden="true" className="size-3.5 motion-safe:animate-spin text-brand-700" />
                Memfilter…
              </>
            ) : (
              <>
                Menampilkan {visible.length} dari {entries.length} pertandingan{" "}
                <span className="hidden sm:inline"></span>
              </>
            )}
          </p>
          {query || category !== "all" || status !== "all" || day !== defaultDay ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => {
                setQuery("");
                setCategory("all");
                setStatus("all");
                setDay(defaultDay);
              }}
            >
              Reset filter
            </Button>
          ) : null}
        </div>
        <div className="flex justify-center">
          <div
            role="group"
            aria-label="Tampilan pertandingan"
            className="flex gap-1 rounded-xl border border-slate-200 bg-slate-100/80 p-1 shadow-sm"
          >
            <Button
              variant={view === "list" ? "default" : "ghost"}
              size="sm"
              aria-pressed={view === "list"}
              onClick={() => setView("list")}
            >
              <List aria-hidden="true" className="mr-1 size-4" />
              List
            </Button>
            <Button
              variant={view === "grid" ? "default" : "ghost"}
              size="sm"
              aria-pressed={view === "grid"}
              onClick={() => setView("grid")}
            >
              <LayoutGrid aria-hidden="true" className="mr-1 size-4" />
              Grid
            </Button>
          </div>
        </div>
      </div>
      <div
        aria-busy={filtering}
        className={`space-y-5 motion-safe:transition-opacity ${filtering ? "opacity-50 motion-safe:delay-100" : ""}`}
      >
      {visible.length ? (
        days.map((key) => {
          const rows = visible.filter(
            (entry) => dayOf(entry) === key,
          );
          if (!rows.length || room <= 0) return null;
          // A time, or the turn of a match given a day but no time ("Giliran #1").
          const timeLabel = (entry: Slotted) =>
            entry.scheduledAt && Number.isFinite(Date.parse(entry.scheduledAt))
              ? dateFormatter("id-ID", {
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: timezone,
                }).format(new Date(entry.scheduledAt))
              : (turnLabel(entry) ?? "Belum dijadwalkan");
          const slots = new Map<string, typeof rows>();
          for (const entry of sortSchedule(rows, timezone)) {
            const time = timeLabel(entry);
            const slot = slots.get(time);
            if (slot) slot.push(entry);
            else slots.set(time, [entry]);
          }
          return (
            <section key={key} aria-label={dayLabel(key)} className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                <h3 className="text-base font-bold text-slate-900">
                  {dayLabel(key)}
                </h3>
                <span className="text-xs text-slate-500">
                  {rows.length} pertandingan
                </span>
              </div>
              <div className="space-y-7">
                {[...slots].map(([time, slot]) => {
                  if (room <= 0) return null;
                  room -= slot.length;
                  const matches = byCourt(slot);
                  const clock = /^\d/.test(time);
                  return (
                    <section
                      key={time}
                      aria-label={clock ? "Pukul " + time : time}
                      // Off-screen times cost the browser nothing until they are scrolled to.
                      className="min-w-0 space-y-3 [contain-intrinsic-size:auto_24rem] [content-visibility:auto]"
                    >
                      <div className="flex items-center gap-3">
                        <h4 className="font-bold text-slate-900">
                          {clock ? "Pukul " + time : time}
                        </h4>
                        <p className="text-xs text-slate-500">
                          {matches.length} pertandingan
                        </p>
                      </div>
                      <div
                        className={
                          shownView === "grid"
                            ? "grid auto-rows-fr items-stretch gap-4 md:grid-cols-2"
                            : "overflow-hidden rounded-2xl border border-slate-200 bg-white divide-y divide-slate-200"
                        }
                      >
                        {matches.map((entry) => {
                          const players = (side: "home" | "away") => {
                            const members =
                              side === "home"
                                ? entry.homePlayers
                                : entry.awayPlayers;
                            return (
                              <div className="space-y-1.5">
                                {members?.length ? (
                                  members.map((player, index) => (
                                    <div key={index}>
                                      <p className="break-words text-sm font-medium leading-snug">
                                        {player.name}
                                        {entry.status === "IN_PROGRESS" && entry.serviceState?.side === (side === "home" ? "HOME" : "AWAY") && entry.serviceState.playerIndex === index ? <span aria-label={`${player.name} sedang servis`} className="ml-1.5 inline-flex align-middle text-brand-700"><Shuttlecock className="size-4" /></span> : null}
                                      </p>
                                      {player.club && (
                                        <p className="mt-0.5 text-xs font-normal text-slate-500">
                                          {player.club}
                                        </p>
                                      )}
                                    </div>
                                  ))
                                ) : (
                                  <>
                                    <p className="break-words text-sm font-semibold">
                                      {side === "home" ? entry.home : entry.away}
                                    </p>
                                    <SquadPlayers
                                      players={(side === "home" ? entry.homeSquad : entry.awaySquad) ?? []}
                                      onCourt={entry.onCourt ?? []}
                                      servingId={entry.servingId}
                                    />
                                  </>
                                )}
                              </div>
                            );
                          };
                          const categoryName = categories.find(
                            (item) => item.id === entry.categoryId,
                          )?.name;
                          const categoryLink = categoryName ? (
                            <Link
                              className="font-semibold hover:text-brand-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                              href={
                                "/tournaments/" +
                                slug +
                                "/category/" +
                                entry.categoryId
                              }
                            >
                              {categoryName}
                            </Link>
                          ) : null;
                          const scores = entry.score?.split(/\u2013| /);
                          const sets = entry.sets ?? [];
                          const setLine = sets.length ? (
                            <p aria-label="Poin per gim" className="flex max-w-32 flex-wrap justify-center gap-x-2 gap-y-0.5 text-base font-semibold tabular-nums text-slate-700 sm:max-w-none sm:text-xl">
                              {sets.map((set, setIndex) => (
                                <span
                                  key={setIndex}
                                  className={
                                    set.live
                                      ? "whitespace-nowrap font-extrabold text-brand-800"
                                      : "whitespace-nowrap"
                                  }
                                >
                                  <span aria-label={`Gim ${setIndex + 1}${set.live ? " (berlangsung)" : ""}: ${set.home} poin`}>{set.home}</span>
                                  <span aria-hidden="true">-</span>
                                  <span aria-label={`Gim ${setIndex + 1}${set.live ? " (berlangsung)" : ""}: ${set.away} poin`}>{set.away}</span>
                                </span>
                              ))}
                            </p>
                          ) : null;
                          const score = scores ? (
                            <>
                              <span>{scores[0]}</span>
                              <span aria-hidden="true"> : </span>
                              <span>{scores[1]}</span>
                              {scores[2] && (
                                <span className="ml-1 text-xs font-normal">
                                  {scores[2]}
                                </span>
                              )}
                            </>
                          ) : null;
                          const statusBadge = entry.status ? (
                            <MatchStatusBadge status={entry.status} />
                          ) : null;
                          const winner = entry.status === "COMPLETED" ? entry.winner : null;
                          return (
                            <article
                              key={entry.id}
                              className={
                                shownView === "grid"
                                  ? "flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border bg-white shadow-sm motion-safe:transition-shadow hover:shadow-md " +
                                    (entry.status === "IN_PROGRESS"
                                      ? "border-brand-200"
                                      : "border-slate-200")
                                  : "p-3 sm:p-4"
                              }
                            >
                              {shownView === "grid" ? (
                                <>
                                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-gradient-to-r from-brand-50/70 to-slate-50 px-4 py-2.5 text-xs">
                                    <div className="min-w-0 text-brand-800">
                                      {categoryLink}
                                      <span className="ml-2 font-normal text-slate-500">
                                        {entry.round}
                                      </span>
                                    </div>
                                    {statusBadge}
                                  </div>
                                  <div className="grid flex-1 grid-rows-2 divide-y divide-slate-100">
                                    {(["home", "away"] as const).map(
                                      (side, index) => (
                                        <div
                                          key={side}
                                          className={
                                            "flex min-h-28 items-center justify-between gap-4 border-l-4 px-4 py-4 " +
                                            (winner === side
                                              ? "border-brand-600 bg-brand-50/70"
                                              : "border-transparent")
                                          }
                                        >
                                          <div
                                            className={
                                              "min-w-0 flex-1 " +
                                              (winner === side
                                                ? "text-brand-800"
                                                : "text-slate-800")
                                            }
                                          >
                                            {players(side)}
                                            {winner === side && (
                                              <span aria-label={`Pemenang: ${side === "home" ? entry.home : entry.away}`} className="mt-1 inline-flex items-center gap-1 rounded-full border border-brand-200 bg-white px-2 py-0.5 text-[10px] font-bold text-brand-800">
                                                <Check
                                                  aria-hidden="true"
                                                  className="size-3"
                                                />
                                                Pemenang
                                              </span>
                                            )}
                                          </div>
                                          {(scores || sets.length > 0) && (
                                            <div className="flex shrink-0 items-center gap-1.5">
                                              {sets.map((set, setIndex) => {
                                                const points = set[side];
                                                const other =
                                                  set[
                                                    side === "home"
                                                      ? "away"
                                                      : "home"
                                                  ];
                                                return (
                                                  <span
                                                    key={setIndex}
                                                    aria-label={`Gim ${setIndex + 1}${set.live ? " (berlangsung)" : ""}: ${points} poin`}
                                                    className={
                                                      "flex h-8 min-w-8 items-center justify-center rounded-lg px-1.5 text-sm tabular-nums " +
                                                      (set.live
                                                        ? "bg-brand-700 font-bold text-white ring-2 ring-brand-200"
                                                        : points > other
                                                          ? "font-bold text-slate-900"
                                                          : "text-slate-400")
                                                    }
                                                  >
                                                    {points}
                                                  </span>
                                                );
                                              })}
                                              {scores && (
                                                <span
                                                  aria-label={
                                                    "Skor " +
                                                    (side === "home"
                                                      ? entry.home
                                                      : entry.away)
                                                  }
                                                  className={
                                                    "ml-1 flex size-10 shrink-0 items-center justify-center rounded-xl text-xl font-bold tabular-nums " +
                                                    (winner === side
                                                      ? "bg-brand-100 text-brand-800"
                                                      : "bg-slate-50 text-slate-700")
                                                  }
                                                >
                                                  {scores[index]}
                                                </span>
                                              )}
                                            </div>
                                          )}
                                        </div>
                                      ),
                                    )}
                                  </div>
                                  <div className="min-h-12 px-4 py-2 text-xs text-slate-500">
                                    {entry.status === "IN_PROGRESS" ? (
                                      <>
                                        <MatchClock startedAt={entry.startedAt} className="text-brand-800" />
                                        <ScoreAge updatedAt={entry.updatedAt} />
                                      </>
                                    ) : null}
                                    {entry.tieLabel && <p>{entry.tieLabel}</p>}
                                    {entry.result && (
                                      <p className="text-brand-800">
                                        {entry.result}
                                      </p>
                                    )}
                                  </div>
                                  <div className="mt-auto flex min-h-12 flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-2.5 text-xs">
                                    <span className="text-slate-500">
                                      {courts.find(
                                        (item) => item.id === entry.courtId,
                                      )?.name ?? "Lapangan belum ditentukan"}
                                      {scores && (
                                        <span className="ml-2">
                                          / Skor {scores[2] ?? "gim"}
                                        </span>
                                      )}
                                    </span>
                                    <Link
                                      href={
                                        "/tournaments/" +
                                        slug +
                                        "/matches/" +
                                        entry.id
                                      }
                                      className="rounded-md py-1 font-semibold text-brand-700 hover:underline focus-visible:ring-2 focus-visible:ring-brand-500"
                                    >
                                      Detail pertandingan
                                    </Link>
                                  </div>
                                </>
                              ) : (
                                <div className="grid items-center gap-3 sm:grid-cols-[130px_minmax(0,1fr)_100px]">
                                  <div className="rounded-lg bg-slate-100 p-2.5 text-xs">
                                    {categoryLink}
                                    <p className="mt-1 text-slate-500">
                                      {entry.round}
                                    </p>
                                    <p className="mt-1 text-slate-500">
                                      {courts.find(
                                        (item) => item.id === entry.courtId,
                                      )?.name ?? "Lapangan belum ditentukan"}
                                    </p>
                                  </div>
                                  <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-stretch gap-1.5 sm:gap-3">
                                    <div
                                      className={
                                        "min-w-0 rounded-xl border p-2 text-right sm:p-3 " +
                                        (winner === "home"
                                          ? "border-brand-200 bg-brand-50/80 text-brand-900 shadow-sm"
                                          : "border-transparent text-slate-800")
                                      }
                                    >
                                      {players("home")}
                                      {winner === "home" ? (
                                        <span aria-label={`Pemenang: ${entry.home}`} className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-brand-800 ring-1 ring-brand-200">
                                          <Check aria-hidden="true" className="size-3" />
                                          Pemenang
                                        </span>
                                      ) : null}
                                    </div>
                                    <div className="flex flex-col items-center justify-center gap-1 text-center">
                                      <p className="text-xs text-slate-400">
                                        vs
                                      </p>
                                      {setLine}
                                      {/* A relay has no games: its running score is the big figure. */}
                                      {scores?.[2] === "poin" ? (
                                        <>
                                          <p aria-label={`Skor ${scores[0]} : ${scores[1]} poin`} className={"whitespace-nowrap text-xl font-extrabold tabular-nums sm:text-3xl " + (entry.status === "IN_PROGRESS" ? "text-brand-800" : "text-slate-700")}>
                                            {scores[0]}
                                            <span aria-hidden="true">-</span>
                                            {scores[1]}
                                          </p>
                                          <p className="text-xs font-semibold text-slate-500">poin</p>
                                        </>
                                      ) : entry.score ? (
                                        <p className="text-xs font-semibold tabular-nums text-slate-500">
                                          {scores?.[2] ? "Skor" : "Gim"} {score}
                                        </p>
                                      ) : null}
                                      {statusBadge}
                                      {entry.status === "IN_PROGRESS" ? <MatchClock startedAt={entry.startedAt} className="text-xs text-brand-800" /> : null}
                                    </div>
                                    <div
                                      className={
                                        "min-w-0 rounded-xl border p-2 sm:p-3 " +
                                        (winner === "away"
                                          ? "border-brand-200 bg-brand-50/80 text-brand-900 shadow-sm"
                                          : "border-transparent text-slate-800")
                                      }
                                    >
                                      {players("away")}
                                      {winner === "away" ? (
                                        <span aria-label={`Pemenang: ${entry.away}`} className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-brand-800 ring-1 ring-brand-200">
                                          <Check aria-hidden="true" className="size-3" />
                                          Pemenang
                                        </span>
                                      ) : null}
                                    </div>
                                  </div>
                                  <Link
                                    href={
                                      "/tournaments/" +
                                      slug +
                                      "/matches/" +
                                      entry.id
                                    }
                                    className="rounded-lg py-2 text-right text-xs font-semibold text-brand-700 hover:underline focus-visible:ring-2 focus-visible:ring-brand-500"
                                  >
                                    Detail pertandingan
                                  </Link>
                                </div>
                              )}
                              {shownView === "list" &&
                                (entry.result || entry.tieLabel) && (
                                  <div className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">
                                    {entry.tieLabel && <p>{entry.tieLabel}</p>}
                                    {entry.result && (
                                      <p className="text-brand-800">
                                        {entry.result}
                                      </p>
                                    )}
                                  </div>
                                )}
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  );
                })}
              </div>
            </section>
          );
        })
      ) : (
        <EmptyState
          title="Tidak ada pertandingan yang cocok"
          description="Coba nama lain atau reset filter untuk melihat semua pertandingan."
        />
      )}
      </div>
    </div>
  );
}
