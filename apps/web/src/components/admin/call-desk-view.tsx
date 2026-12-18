"use client";

import { AdminViewerCount } from "@/components/viewer-count";
import { resolveTimeZone, type CallDesk } from "@tournament/contracts";
import { AlertTriangle, Copy, FileSpreadsheet, Info, Megaphone, Receipt, Search, Siren, X } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { CallVoiceSettings } from "@/components/admin/call-voice-settings";
import { DeskWalkover } from "@/components/admin/desk-walkover";
import { ReasonAction } from "@/components/admin/confirm-action";
import { Feedback, errorMessage } from "@/components/admin/feedback";
import { selectClassName } from "@/components/admin/form-field";
import { PublicLiveSwitch } from "@/components/admin/public-live-switch";
import { defaultDay, matchDays } from "@/components/admin/results-export";
import { TournamentPicker } from "@/components/admin/tournament-picker";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { useAutoFill } from "@/hooks/use-auto-fill";
import { useCallDesk } from "@/hooks/use-call-desk";
import { useCallVoice } from "@/hooks/use-call-voice";
import { adminApi } from "@/lib/api/admin";
import { ApiClientError } from "@/lib/api/client";
import { fillPlan } from "@/lib/call-desk";
import { dayKeyOf, longDay, timeOf, zoneLabel } from "@/lib/export/competition-export";
import { refereeCallReasonLabel } from "@/lib/labels";
import { startRefereeAlarm } from "@/lib/referee-alert";
import { cn } from "@/lib/utils";
import { playDay, turnLabel } from "@/lib/schedule-slot";
import { relayBoard } from "@/lib/monitor-board";

type DeskCourt = CallDesk["courts"][number];
type DeskMatch = CallDesk["queue"][number] | NonNullable<DeskCourt["waiting"]> | DeskCourt["queued"][number];

/** Matches shown before "show all": a few time blocks are what the desk works from. */
const SHOWN = 40;
/** Lined-up matches listed on a court card before "+N lagi". */
const QUEUED_SHOWN = 3;
/** Matches "Isi otomatis" tries for one court before leaving it: the rest are blocked the same way. */
const FILL_TRIES = 8;
/** Day choices besides a day key (YYYY-MM-DD). */
const ALL_DAYS = "all";
const UNSCHEDULED = "none";

/** Case and accent blind, so "komang" finds "Kōmang". */
const normalize = (value: string) =>
  value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("id-ID").trim();

const teamsOf = (match: DeskMatch) =>
  `${match.context.homeTeam?.displayName ?? "Belum ditentukan"} vs ${match.context.awayTeam?.displayName ?? "Belum ditentukan"}`;

/** What the announcer reads out. */
export function announcement(
  match: DeskMatch,
  court: { name: string },
): string {
  const number = match.matchNumber ? ` nomor ${match.matchNumber}` : "";
  return `Panggilan pertandingan ${match.context.category.name}, ${match.roundLabel}${number}: ${match.context.homeTeam?.displayName ?? "-"} melawan ${match.context.awayTeam?.displayName ?? "-"}. Silakan menuju ${court.name}.`;
}

/** What the announcer reads out for a lined-up match: get ready, wait at the desk. */
export function preparation(
  match: DeskMatch,
  court: { name: string },
): string {
  const number = match.matchNumber ? ` nomor ${match.matchNumber}` : "";
  return `Persiapan pertandingan ${match.context.category.name}, ${match.roundLabel}${number}: ${match.context.homeTeam?.displayName ?? "-"} melawan ${match.context.awayTeam?.displayName ?? "-"}. Mohon mempersiapkan diri dan menunggu di meja panitia untuk pertandingan berikutnya di ${court.name}.`;
}

export function CallDeskView() {
  const tournamentId = useSearchParams().get("tournamentId");
  return (
    <>
      <PageHeading
        eyebrow="Operasional turnamen"
        title="Meja panggil"
        description="Panggil pertandingan ke lapangan. HP wasit di lapangan itu langsung menampilkannya."
        {...(tournamentId ? { action: <AdminViewerCount tournamentId={tournamentId} /> } : {})}
      />
      {tournamentId ? (
        <Desk tournamentId={tournamentId} />
      ) : (
        <TournamentPicker
          description="Pilih turnamen yang sedang berjalan."
          linkFor={(id) => `/admin/call-desk?tournamentId=${id}`}
        />
      )}
    </>
  );
}

export function Desk({ tournamentId }: { tournamentId: string }) {
  const { api } = useAuth();
  const tournament = useAdminResource(
    () => adminApi.tournaments.get(api, tournamentId),
    [api, tournamentId],
  );
  const desk = useCallDesk(tournamentId);
  const mutation = useAdminMutation();
  const voice = useCallVoice();
  // `?day=` opens that day; null lets the desk follow the day being played.
  const [chosenDay, setChosenDay] = useState<string | null>(useSearchParams().get("day"));
  const [showAll, setShowAll] = useState(false);
  const [search, setSearch] = useState("");
  const [now, setNow] = useState(() => Date.now());
  // What the last automatic round did, until the next one.
  const [auto, setAuto] = useAutoFill(tournamentId);
  const [filled, setFilled] = useState<{ text: string | null; error: string | null } | null>(null);

  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(clock);
  }, []);

  // The alarm rings for as long as any court waits for the referee, until the call is
  // marked handled here or taken back on that court's phone.
  const calling = desk.data?.courts.some((court) => court.refereeCall) ?? false;
  useEffect(() => {
    if (calling) return startRefereeAlarm();
  }, [calling]);

  async function resolveRefereeCall(court: DeskCourt) {
    const result = await mutation.run(
      () => adminApi.callDesk.resolveRefereeCall(api, court.id),
      `Panggilan referee ${court.name} ditandai sudah ditangani.`,
    );
    if (result) await desk.refresh();
  }

  if (!desk.data)
    return desk.error ? (
      <ErrorState description={errorMessage(desk.error)} />
    ) : (
      <LoadingState label="Memuat meja panggil…" />
    );

  const timeZone = resolveTimeZone(tournament.data?.timezone);
  const { courts, queue: allWaiting } = desk.data;
  const open = courts.filter((court) => court.status !== "UNAVAILABLE");

  // The desk works one day at a time: today, or the next day still to play once today's
  // matches are all called. Courts are never filtered: they show what is really happening.
  const dayOf = (match: DeskMatch) => playDay(match, timeZone) ?? UNSCHEDULED;
  const days = matchDays(allWaiting, timeZone);
  const hasUnscheduled = allWaiting.some((match) => playDay(match, timeZone) === null);
  const autoDay =
    defaultDay(days, dayKeyOf(new Date().toISOString(), timeZone)) ??
    (hasUnscheduled ? UNSCHEDULED : ALL_DAYS);
  const day =
    chosenDay === ALL_DAYS ||
    (chosenDay !== null && days.includes(chosenDay)) ||
    (chosenDay === UNSCHEDULED && hasUnscheduled)
      ? chosenDay
      : autoDay;
  // Search by player or team name (also category, round, match number or import code).
  const words = normalize(search).split(/\s+/).filter(Boolean);
  const found = (match: DeskMatch) => {
    if (words.length === 0) return true;
    const text = normalize(
      [teamsOf(match), match.context.category.name, match.roundLabel, match.matchNumber ? `#${match.matchNumber}` : "", match.externalRef ?? ""].join(" "),
    );
    return words.every((word) => text.includes(word));
  };
  const onDay = day === ALL_DAYS ? allWaiting : allWaiting.filter((match) => dayOf(match) === day);
  const queue = onDay.filter(found);
  // Found, but on another day: say so instead of an empty list.
  const elsewhere = words.length > 0 && day !== ALL_DAYS ? allWaiting.filter((match) => dayOf(match) !== day && found(match)).length : 0;
  // Matches of earlier days still waiting: easy to forget once the day moves on.
  const leftovers =
    day === ALL_DAYS || day === UNSCHEDULED
      ? []
      : allWaiting.filter((match) => dayOf(match) !== UNSCHEDULED && dayOf(match) < day);
  const countOn = (key: string) => allWaiting.filter((match) => dayOf(match) === key).length;
  const suggestion = queue.find((match) => match.busy === null)?.id ?? null;
  // "Isi otomatis" follows the chosen day (not the name search) in the order listed below.
  const plan = fillPlan(courts, onDay);
  // The state of the desk "Isi otomatis" acts on; empty when there is nothing to do.
  const fillKey =
    plan.count === 0
      ? ""
      : [
          ...plan.drafts.map((court) => `${court.id}:${court.queued[0]!.id}`),
          ...plan.open.map((court) => court.id),
          "|",
          ...plan.pool.slice(0, 30).map((match) => match.id),
        ].join(",");
  const pickDay = (next: string) => {
    setChosenDay(next);
    setShowAll(false);
  };

  async function call(match: DeskMatch, court: DeskCourt) {
    const result = await mutation.run(
      () => adminApi.callDesk.call(api, match.id, court.id),
      "",
    );
    if (!result) return;
    // The announcement shows on that court's card at once, where it can be read out again.
    desk.place("call", court.id, result);
    void desk.refresh();
  }

  // A court that already has a call takes more as a draft: its phone lists them as coming next.
  async function lineUp(match: DeskMatch, court: DeskCourt) {
    const result = await mutation.run(
      () => adminApi.callDesk.queue(api, match.id, court.id),
      `Masuk antrean ${court.name}.`,
    );
    if (!result) return;
    desk.place("queue", court.id, result);
    void desk.refresh();
  }

  async function unqueue(match: DeskMatch) {
    const result = await mutation.run(
      () => adminApi.callDesk.unqueue(api, match.id),
      "Dikeluarkan dari antrean lapangan.",
    );
    if (!result) return;
    desk.forget(match.id);
    await desk.refresh();
  }

  async function uncall(match: DeskMatch) {
    const result = await mutation.run(
      () => adminApi.callDesk.uncall(api, match.id),
      "Panggilan dibatalkan.",
    );
    if (!result) return;
    desk.forget(match.id);
    await desk.refresh();
  }

  /**
   * Calls the next matches to the empty courts, only while the desk's "Isi otomatis" switch is
   * on (the desk is manual otherwise). The server still guards every call (a player cannot be on
   * two courts), so a match it refuses is passed over for the next one.
   */
  async function fillFreeCourts() {
    setFilled(null);
    const outcome = await mutation.run(async () => {
      const placed: string[] = [];
      const used = new Set<string>();
      let stopped: string | null = null;
      const label = (match: DeskMatch) => (match.matchNumber ? `#${match.matchNumber}` : teamsOf(match));
      const place = async (match: DeskMatch, court: DeskCourt) => {
        const result = await adminApi.callDesk.call(api, match.id, court.id);
        desk.place("call", court.id, result);
        used.add(match.id);
        placed.push(`${label(match)} ke ${court.name}`);
      };
      for (const court of plan.drafts) {
        try {
          await place(court.queued[0]!, court);
        } catch (cause) {
          const code = cause instanceof ApiClientError ? cause.code : null;
          // A player went to another court since the desk was read: leave that court's line alone.
          if (code === "TEAM_ALREADY_PLAYING" || code === "INVALID_MATCH_TRANSITION" || code === "COURT_OCCUPIED") continue;
          stopped = errorMessage(cause);
          break;
        }
      }
      courts: for (const court of stopped ? [] : plan.open) {
        let tries = 0;
        for (const match of plan.pool) {
          if (used.has(match.id)) continue;
          if (tries >= FILL_TRIES) break;
          tries += 1;
          try {
            await place(match, court);
            break;
          } catch (cause) {
            const code = cause instanceof ApiClientError ? cause.code : null;
            // Taken by another desk meanwhile, or a player now elsewhere: try the next match.
            if (code === "TEAM_ALREADY_PLAYING" || code === "INVALID_MATCH_TRANSITION") continue;
            // This court was just given a call by another desk: on to the next court.
            if (code === "COURT_OCCUPIED") continue courts;
            stopped = errorMessage(cause);
            break courts;
          }
        }
      }
      return { placed, stopped };
    }, "");
    void desk.refresh();
    if (!outcome) return;
    const { placed, stopped } = outcome;
    // A round that found nothing to call says nothing: it runs again when something changes.
    if (placed.length === 0 && !stopped) return;
    setFilled({
      error: stopped,
      text:
        placed.length > 0
          ? `Otomatis: ${placed.length} pertandingan dipanggil: ${placed.join(", ")}.`
          : null,
    });
  }

  async function walkover(match: DeskMatch, absentTeamId: string) {
    const result = await mutation.run(
      () => adminApi.callDesk.walkover(api, match.id, absentTeamId, match.revision),
      "Walkover dicatat.",
    );
    if (result) await desk.refresh();
  }

  const blocks: { key: string; matches: CallDesk["queue"] }[] = [];
  for (const match of showAll ? queue : queue.slice(0, SHOWN)) {
    const key = match.scheduledAt
      ? timeOf(match.scheduledAt, timeZone)
      : turnLabel(match) ?? "Tanpa jam";
    const last = blocks.at(-1);
    if (last?.key === key) last.matches.push(match);
    else blocks.push({ key, matches: [match] });
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          {tournament.data?.name} · jam dalam {zoneLabel(timeZone)}
        </p>
        <div className="flex flex-wrap gap-2">
        <Button asChild size="sm" variant="outline">
          <Link href={`/admin/shuttles?tournamentId=${tournamentId}`}>
            <Receipt aria-hidden="true" className="size-4" />
            Rekap kok
          </Link>
        </Button>
        <Button asChild size="sm" variant="outline">
          <Link href={`/admin/schedule-import?tournamentId=${tournamentId}`}>
            <FileSpreadsheet aria-hidden="true" className="size-4" />
            Impor jadwal PBSI
          </Link>
        </Button>
        </div>
      </div>

      <div className="relative flex flex-wrap items-center gap-x-3 gap-y-2">
        <PublicLiveSwitch variant="chip" tournamentId={tournamentId} />
        <CallVoiceSettings voice={voice} />
        {courts.length > 0 ? (
          <>
            <button
              type="button"
              role="switch"
              aria-checked={auto}
              title={
                auto
                  ? `Aktif: tiap ada lapangan kosong, pertandingan berikutnya (${day === ALL_DAYS ? "semua hari" : "hari yang dipilih"}) langsung dipanggil selama halaman ini terbuka. Matikan kapan saja.`
                  : 'Nyalakan agar lapangan yang kosong langsung diisi pertandingan berikutnya. Salah pilih? Pakai "Batal panggil" di lapangannya.'
              }
              onClick={() => setAuto(!auto)}
              className="flex h-9 items-center gap-2 rounded-full px-2 text-sm font-medium text-slate-900 hover:bg-slate-100"
            >
              <span
                aria-hidden="true"
                className={cn("relative h-5 w-9 rounded-full transition-colors", auto ? "bg-brand-600" : "bg-slate-300")}
              >
                <span className={cn("absolute top-0.5 size-4 rounded-full bg-white shadow transition-all", auto ? "left-[1.125rem]" : "left-0.5")} />
              </span>
              Isi otomatis
              <Info aria-hidden="true" className="size-4 text-slate-400" />
            </button>
            <AutoFill active={auto} signature={fillKey} busy={mutation.pending} run={() => void fillFreeCourts()} />
          </>
        ) : null}
      </div>

      <Feedback error={mutation.error ?? filled?.error ?? null} success={filled?.text ?? null} />

      <section
        aria-label="Lapangan"
        className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        {courts.map((court) => {
          const relay = court.playing ? relayBoard(court.playing) : null;
          const active =
            court.playing?.sets?.find((set) => set.status === "IN_PROGRESS") ??
            court.playing?.sets?.at(-1);
          const waitingMinutes = court.waiting?.calledAt
            ? Math.max(
                0,
                Math.round((now - Date.parse(court.waiting.calledAt)) / 60_000),
              )
            : 0;
          const state =
            court.status === "UNAVAILABLE"
              ? "closed"
              : court.playing
                ? "playing"
                : court.waiting
                  ? "called"
                  : "free";
          return (
            <Card
              key={court.id}
              data-referee-call={court.refereeCall ? "true" : undefined}
              className={cn(
                "rounded-2xl shadow-sm",
                state === "free" && "border-brand-400 ring-1 ring-brand-300",
                court.refereeCall && "border-red-500 bg-red-100 ring-2 ring-red-500 motion-safe:animate-referee-call",
              )}
            >
              <CardContent className="space-y-2 p-4">
                {court.refereeCall ? (
                  <div role="alert" className="space-y-1.5 rounded-xl bg-red-600 p-2 text-white">
                    <p className="flex items-center gap-1.5 text-sm font-black uppercase tracking-wide">
                      <Siren aria-hidden="true" className="size-4 shrink-0" />
                      Referee dipanggil
                    </p>
                    <p className="text-sm font-semibold">
                      {refereeCallReasonLabel[court.refereeCall.reason]} ·{" "}
                      {Math.max(0, Math.round((now - Date.parse(court.refereeCall.calledAt)) / 60_000))} menit lalu
                    </p>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 w-full bg-white text-xs text-red-800 hover:bg-red-50"
                      disabled={mutation.pending}
                      onClick={() => void resolveRefereeCall(court)}
                    >
                      Sudah ditangani
                    </Button>
                  </div>
                ) : null}
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold text-slate-900">{court.name}</p>
                  <Badge
                    variant="outline"
                    className={cn(
                      "border-0",
                      {
                        closed: "bg-slate-100 text-slate-500",
                        playing: "bg-sky-50 text-sky-800",
                        called: "bg-amber-100 text-amber-900",
                        free: "bg-brand-100 text-brand-900",
                      }[state],
                    )}
                  >
                    {
                      {
                        closed: "Ditutup",
                        playing: "Sedang main",
                        called: "Menunggu pemain",
                        free: "Kosong",
                      }[state]
                    }
                  </Badge>
                </div>
                {court.playing ? (
                  <div className="text-sm">
                    <p className="text-xs text-slate-500">
                      {court.playing.context.category.name} ·{" "}
                      {court.playing.roundLabel}
                    </p>
                    <p className="break-words text-slate-900">
                      {teamsOf(court.playing)}
                    </p>
                    {relay?.segment ? (
                      <p className="font-bold tabular-nums text-slate-900">
                        Segmen {relay.segment.number}: {relay.sets[0]!.homeScore}–
                        {relay.sets[0]!.awayScore}
                        <span className="ml-2 text-xs font-normal text-slate-500">
                          {relay.segment.waiting ? "menunggu pemain" : `target ${relay.segment.target}`}
                        </span>
                      </p>
                    ) : active ? (
                      <p className="font-bold tabular-nums text-slate-900">
                        Gim {active.setNumber}: {active.homeScore}–
                        {active.awayScore}
                        <span className="ml-2 text-xs font-normal text-slate-500">
                          gim {court.playing.homeSetsWon}–
                          {court.playing.awaySetsWon}
                        </span>
                      </p>
                    ) : null}
                  </div>
                ) : null}
                {court.waiting ? (
                  <div className="space-y-1 rounded-xl bg-amber-50 p-2 text-sm">
                    <p className="text-xs text-amber-900">
                      {court.playing ? "Berikutnya" : "Dipanggil"} ·{" "}
                      {waitingMinutes} menit lalu
                    </p>
                    <p className="break-words text-slate-900">
                      {teamsOf(court.waiting)}
                    </p>
                    <p className="text-xs text-slate-600">
                      {announcement(court.waiting, court)}
                    </p>
                    <div className="flex flex-wrap gap-1">
                      <Button
                        size="sm"
                        className="h-8 px-2 text-xs"
                        aria-label={`Bacakan panggilan ${court.name}`}
                        onClick={() => voice.speak(announcement(court.waiting!, court))}
                      >
                        <Megaphone aria-hidden="true" className="size-3.5" />
                        Bacakan
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 bg-white px-2 text-xs"
                        aria-label={`Salin panggilan ${court.name}`}
                        onClick={() =>
                          void navigator.clipboard
                            ?.writeText(announcement(court.waiting!, court))
                            .catch(() => undefined)
                        }
                      >
                        <Copy aria-hidden="true" className="size-3.5" />
                        Salin
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-8 px-2 text-xs"
                        disabled={mutation.pending}
                        onClick={() => void uncall(court.waiting!)}
                      >
                        Batal panggil
                      </Button>
                      <DeskWalkover
                        match={court.waiting}
                        pending={mutation.pending}
                        onConfirm={(absent) => walkover(court.waiting!, absent)}
                      />
                    </div>
                  </div>
                ) : null}
                {court.queued.length > 0 ? (
                  <div className="space-y-1 border-t border-slate-100 pt-2">
                    <p className="text-xs font-semibold text-slate-600">
                      Antrean berikutnya · {court.queued.length}
                    </p>
                    <ol className="space-y-1">
                      {court.queued.slice(0, QUEUED_SHOWN).map((match, index) => (
                        <li
                          key={match.id}
                          className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-50 px-2 py-1.5 text-xs"
                        >
                          <span className="min-w-0 flex-1 basis-32 break-words text-slate-800">
                            {index + 1}. {teamsOf(match)}
                            {match.busy ? (
                              <span className="block text-amber-800">{match.busy}</span>
                            ) : null}
                          </span>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 bg-white px-2 text-xs"
                            aria-label={`Bacakan persiapan ${teamsOf(match)}`}
                            title={preparation(match, court)}
                            onClick={() => voice.speak(preparation(match, court))}
                          >
                            <Megaphone aria-hidden="true" className="size-3.5" />
                            Bacakan
                          </Button>
                          {index === 0 && court.waiting === null && state !== "closed" ? (
                            <Button
                              size="sm"
                              className="h-7 px-2 text-xs"
                              disabled={mutation.pending || match.busy !== null}
                              onClick={() => void call(match, court)}
                            >
                              Panggil
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs"
                            aria-label={`Keluarkan ${teamsOf(match)} dari antrean ${court.name}`}
                            disabled={mutation.pending}
                            onClick={() => void unqueue(match)}
                          >
                            Keluarkan
                          </Button>
                          <DeskWalkover
                            match={match}
                            pending={mutation.pending}
                            className="h-7"
                            onConfirm={(absent) => walkover(match, absent)}
                          />
                        </li>
                      ))}
                    </ol>
                    {court.queued.length > QUEUED_SHOWN ? (
                      <p className="text-xs text-slate-500">
                        +{court.queued.length - QUEUED_SHOWN} lagi
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </section>

      {allWaiting.length > 0 ? (
        <div className="flex flex-wrap items-end gap-3">
          <label className="block space-y-1 text-sm">
            <span className="font-medium text-slate-900">Hari</span>
            <select
              className={`${selectClassName} h-10 w-auto`}
              value={day}
              onChange={(event) => pickDay(event.target.value)}
            >
              {days.map((key) => (
                <option key={key} value={key}>
                  {longDay(key)} ({countOn(key)} menunggu)
                </option>
              ))}
              {hasUnscheduled ? (
                <option value={UNSCHEDULED}>
                  Belum dijadwalkan ({countOn(UNSCHEDULED)})
                </option>
              ) : null}
              <option value={ALL_DAYS}>Semua hari ({allWaiting.length})</option>
            </select>
          </label>
          <label className="block min-w-0 flex-1 basis-56 space-y-1 text-sm sm:max-w-sm">
            <span className="font-medium text-slate-900">Cari pemain</span>
            <span className="relative block">
              <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3 size-4 text-slate-400" />
              <Input
                type="search"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setShowAll(false);
                }}
                placeholder="Nama pemain, tim, atau nomor partai"
                className="h-10 pl-9 pr-9"
              />
              {search ? (
                <button
                  type="button"
                  aria-label="Hapus pencarian"
                  onClick={() => setSearch("")}
                  className="absolute right-2 top-2 grid size-6 place-items-center rounded-md text-slate-500 hover:bg-slate-100"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              ) : null}
            </span>
          </label>
          {elsewhere > 0 ? (
            <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
              {elsewhere} hasil lain di hari lain.
              <Button size="sm" variant="outline" className="h-8 bg-white" onClick={() => setChosenDay(ALL_DAYS)}>
                Cari di semua hari
              </Button>
            </div>
          ) : null}
          {leftovers.length > 0 ? (
            <div
              role="status"
              className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950"
            >
              <AlertTriangle aria-hidden="true" className="size-4 shrink-0" />
              {leftovers.length} pertandingan dari hari sebelumnya belum dipanggil.
              <Button
                size="sm"
                variant="outline"
                className="h-8 bg-white"
                onClick={() => pickDay(dayOf(leftovers[0]!))}
              >
                Lihat
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {courts.length === 0 ? (
        <EmptyState
          title="Belum ada lapangan"
          description="Tambahkan lapangan di halaman Lapangan dulu."
        />
      ) : queue.length === 0 && words.length > 0 ? (
        <EmptyState
          title="Pemain tidak ditemukan"
          description={`Tidak ada pertandingan menunggu yang cocok dengan "${search.trim()}"${day === ALL_DAYS ? "" : " di hari ini"}. Pertandingan yang sudah dipanggil atau sedang main ada di kartu lapangan di atas.`}
        />
      ) : queue.length === 0 ? (
        <EmptyState
          title="Tidak ada pertandingan yang menunggu"
          description="Semua pertandingan sudah dipanggil atau selesai. Impor jadwal hari berikutnya bila perlu."
        />
      ) : (
        <section aria-label="Menunggu panggilan" className="space-y-4">
          {blocks.map((block) => (
            <div key={block.key} className="space-y-2">
              <h3 className="text-sm font-bold text-slate-700">
                {block.key}{" "}
                <span className="font-normal text-slate-400">
                  · {block.matches.length} pertandingan
                </span>
              </h3>
              <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
                {block.matches.map((match) => (
                  <li
                    key={match.id}
                    className={cn(
                      // Many courts with long names wrap inside their column instead of
                      // squeezing the match details into a sliver on wide screens.
                      "grid gap-2 p-3 xl:grid-cols-[minmax(16rem,1fr)_minmax(0,1.6fr)] xl:items-center",
                      match.id === suggestion && "bg-brand-50/60",
                    )}
                  >
                    <div className="min-w-0">
                      <p className="text-xs text-slate-500">
                        {match.matchNumber ? `#${match.matchNumber} · ` : ""}
                        {match.context.category.name} · {match.roundLabel}
                        {match.id === suggestion ? (
                          <span className="ml-2 font-semibold text-brand-700">
                            Saran berikutnya
                          </span>
                        ) : null}
                      </p>
                      <p className="break-words font-medium text-slate-900">
                        {teamsOf(match)}
                      </p>
                      {match.busy ? (
                        <p className="text-xs text-amber-800">{match.busy}</p>
                      ) : null}
                    </div>
                    <div
                      className="flex min-w-0 flex-wrap gap-1.5 xl:justify-end"
                      role="group"
                      aria-label={`Panggil ${teamsOf(match)} ke`}
                    >
                      {open.map((court) => {
                        // A court with a call already waiting takes this one as a draft.
                        const draft = court.waiting !== null;
                        const teamsKnown = match.context.homeTeam !== null && match.context.awayTeam !== null;
                        return (
                          <Button
                            key={court.id}
                            size="sm"
                            variant={draft || court.playing ? "outline" : "default"}
                            className={cn(
                              "h-auto min-h-9 max-w-full whitespace-normal py-1.5 text-left",
                              draft && "border-dashed",
                            )}
                            disabled={mutation.pending || (draft ? !teamsKnown : match.busy !== null)}
                            title={
                              draft
                                ? `${court.name} sudah punya panggilan: masukkan ke antrean lapangan ini`
                                : court.playing
                                  ? `${court.name} masih dipakai: dipanggil sebagai partai berikutnya`
                                  : `Panggil ke ${court.name}`
                            }
                            onClick={() => void (draft ? lineUp(match, court) : call(match, court))}
                          >
                            {court.name}
                            {draft || court.playing ? (
                              <span className="text-xs font-normal">
                                {draft ? "(antrekan)" : "(berikutnya)"}
                              </span>
                            ) : null}
                          </Button>
                        );
                      })}
                      {open.length === 0 ? (
                        <span className="text-xs text-slate-500">
                          Semua lapangan ditutup
                        </span>
                      ) : null}
                      <DeskWalkover
                        match={match}
                        pending={mutation.pending}
                        className="h-auto min-h-9"
                        onConfirm={(absent) => walkover(match, absent)}
                      />
                      {match.externalRef !== null ? (
                        <ReasonAction
                          label="Hapus"
                          title="Hapus partai ini?"
                          description={`${teamsOf(match)} (${match.externalRef}) dihapus permanen dari jadwal dan meja panggil, misalnya karena sudah tidak ada di file Tournament Planner terbaru. Alasannya dicatat di log.`}
                          variant="ghost"
                          pending={mutation.pending}
                          onConfirm={async (reason) => {
                            const removed = await mutation.run(
                              () => adminApi.matches.remove(api, match.id, reason),
                              "Partai dihapus.",
                            );
                            if (removed) await desk.refresh();
                          }}
                        />
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {queue.length > SHOWN && !showAll ? (
            <Button variant="outline" onClick={() => setShowAll(true)}>
              Tampilkan semua ({queue.length})
            </Button>
          ) : null}
        </section>
      )}
    </div>
  );
}

/**
 * Runs `run` when the switch is on and the desk has something to fill, once for each state of
 * the desk: a round that could not place anything waits until courts or matches change.
 */
function AutoFill({ active, signature, busy, run }: { active: boolean; signature: string; busy: boolean; run: () => void }) {
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (!active) {
      last.current = null;
      return;
    }
    if (busy || signature === "" || last.current === signature) return;
    last.current = signature;
    run();
  });
  return null;
}
