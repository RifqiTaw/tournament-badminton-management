"use client";

import { resolveTimeZone, type CallDesk } from "@tournament/contracts";
import { AlertTriangle, Copy, FileSpreadsheet, Megaphone } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { CallVoiceSettings } from "@/components/admin/call-voice-settings";
import { ReasonAction } from "@/components/admin/confirm-action";
import { Feedback, errorMessage } from "@/components/admin/feedback";
import { selectClassName } from "@/components/admin/form-field";
import { PublicLiveSwitch } from "@/components/admin/public-live-switch";
import { defaultDay, matchDays } from "@/components/admin/results-export";
import { TournamentPicker } from "@/components/admin/tournament-picker";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
import { useRealtime } from "@/components/realtime/realtime-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { useAdminMutation, useAdminResource } from "@/hooks/use-admin-resource";
import { useCallVoice } from "@/hooks/use-call-voice";
import { adminApi } from "@/lib/api/admin";
import { dayKeyOf, longDay, timeOf, zoneLabel } from "@/lib/export/competition-export";
import { cn } from "@/lib/utils";

type DeskCourt = CallDesk["courts"][number];
type DeskMatch = CallDesk["queue"][number] | NonNullable<DeskCourt["waiting"]>;

/** Matches shown before "show all": a few time blocks are what the desk works from. */
const SHOWN = 40;
/** Day choices besides a day key (YYYY-MM-DD). */
const ALL_DAYS = "all";
const UNSCHEDULED = "none";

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

export function CallDeskView() {
  const tournamentId = useSearchParams().get("tournamentId");
  return (
    <>
      <PageHeading
        eyebrow="Operasional turnamen"
        title="Meja panggil"
        description="Panggil pertandingan ke lapangan. HP wasit di lapangan itu langsung menampilkannya."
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
  const realtime = useRealtime();
  const tournament = useAdminResource(
    () => adminApi.tournaments.get(api, tournamentId),
    [api, tournamentId],
  );
  const desk = useAdminResource(
    () => adminApi.callDesk.get(api, tournamentId),
    [api, tournamentId],
  );
  const mutation = useAdminMutation();
  const voice = useCallVoice();
  // `?day=` opens that day; null lets the desk follow the day being played.
  const [chosenDay, setChosenDay] = useState<string | null>(useSearchParams().get("day"));
  const [showAll, setShowAll] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // Every change in the tournament can move a court; reload once things settle.
  const reload = useRef(desk.reload);
  reload.current = desk.reload;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void reload.current(), 600);
    };
    const off = realtime.subscribe(
      { scope: "TOURNAMENT", id: tournamentId },
      soon,
    );
    const offReconnect = realtime.onReconnect(soon);
    const poll = setInterval(() => void reload.current(), 20_000);
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      off();
      offReconnect();
      clearTimeout(timer);
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [realtime, tournamentId]);

  if (!desk.data)
    return desk.error ? (
      <ErrorState description={errorMessage(desk.error)} />
    ) : (
      <LoadingState label="Memuat meja panggil…" />
    );

  const timeZone = resolveTimeZone(tournament.data?.timezone);
  const { courts, queue: allWaiting } = desk.data;
  const open = courts.filter((court) => court.status !== "UNAVAILABLE");
  // A court takes one call at a time: free, or playing with nothing called next yet.
  const callable = open.filter((court) => court.waiting === null);

  // The desk works one day at a time: today, or the next day still to play once today's
  // matches are all called. Courts are never filtered: they show what is really happening.
  const dayOf = (match: DeskMatch) =>
    match.scheduledAt ? dayKeyOf(match.scheduledAt, timeZone) : UNSCHEDULED;
  const days = matchDays(allWaiting, timeZone);
  const hasUnscheduled = allWaiting.some((match) => match.scheduledAt === null);
  const autoDay =
    defaultDay(days, dayKeyOf(new Date().toISOString(), timeZone)) ??
    (hasUnscheduled ? UNSCHEDULED : ALL_DAYS);
  const day =
    chosenDay === ALL_DAYS ||
    (chosenDay !== null && days.includes(chosenDay)) ||
    (chosenDay === UNSCHEDULED && hasUnscheduled)
      ? chosenDay
      : autoDay;
  const queue =
    day === ALL_DAYS ? allWaiting : allWaiting.filter((match) => dayOf(match) === day);
  // Matches of earlier days still waiting: easy to forget once the day moves on.
  const leftovers =
    day === ALL_DAYS || day === UNSCHEDULED
      ? []
      : allWaiting.filter((match) => match.scheduledAt !== null && dayOf(match) < day);
  const countOn = (key: string) => allWaiting.filter((match) => dayOf(match) === key).length;
  const suggestion = queue.find((match) => match.busy === null)?.id ?? null;
  const pickDay = (next: string) => {
    setChosenDay(next);
    setShowAll(false);
  };

  async function call(match: DeskMatch, court: DeskCourt) {
    const result = await mutation.run(
      () => adminApi.callDesk.call(api, match.id, court.id),
      "",
    );
    // The announcement then shows on that court's card, where it can be read out again.
    if (result) await desk.reload();
  }

  async function uncall(match: DeskMatch) {
    const result = await mutation.run(
      () => adminApi.callDesk.uncall(api, match.id),
      "Panggilan dibatalkan.",
    );
    if (result) await desk.reload();
  }

  const blocks: { key: string; matches: CallDesk["queue"] }[] = [];
  for (const match of showAll ? queue : queue.slice(0, SHOWN)) {
    const key = match.scheduledAt
      ? timeOf(match.scheduledAt, timeZone)
      : "Tanpa jam";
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
        <Button asChild size="sm" variant="outline">
          <Link href={`/admin/schedule-import?tournamentId=${tournamentId}`}>
            <FileSpreadsheet aria-hidden="true" className="size-4" />
            Impor jadwal PBSI
          </Link>
        </Button>
      </div>

      <PublicLiveSwitch tournamentId={tournamentId} />
      <CallVoiceSettings voice={voice} />

      <Feedback error={mutation.error} />

      <section
        aria-label="Lapangan"
        className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        {courts.map((court) => {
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
              className={cn(
                "rounded-2xl shadow-sm",
                state === "free" && "border-brand-400 ring-1 ring-brand-300",
              )}
            >
              <CardContent className="space-y-2 p-4">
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
                    {active ? (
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
                    </div>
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
                      "grid gap-2 p-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center",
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
                      className="flex flex-wrap gap-1.5"
                      role="group"
                      aria-label={`Panggil ${teamsOf(match)} ke`}
                    >
                      {callable.map((court) => (
                        <Button
                          key={court.id}
                          size="sm"
                          variant={court.playing ? "outline" : "default"}
                          disabled={mutation.pending || match.busy !== null}
                          title={
                            court.playing
                              ? `${court.name} masih dipakai: dipanggil sebagai partai berikutnya`
                              : `Panggil ke ${court.name}`
                          }
                          onClick={() => void call(match, court)}
                        >
                          {court.name}
                          {court.playing ? (
                            <span className="text-xs font-normal">
                              (berikutnya)
                            </span>
                          ) : null}
                        </Button>
                      ))}
                      {callable.length === 0 ? (
                        <span className="text-xs text-slate-500">
                          Semua lapangan sudah punya panggilan
                        </span>
                      ) : null}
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
                            if (removed) await desk.reload();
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
