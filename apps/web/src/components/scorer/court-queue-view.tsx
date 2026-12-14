"use client";

import {
  resolveTimeZone,
  type ScorerMatchSummary,
  type ScorerTournamentCourts,
} from "@tournament/contracts";
import {
  Activity,
  ArrowRight,
  CalendarClock,
  MapPin,
  MonitorPlay,
  Play,
  RefreshCw,
  Repeat,
  Smartphone,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { errorMessage, Feedback } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { OpeningScript } from "@/components/scorer/intro-script";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { useAdminResource, useRetryWhileUnreachable } from "@/hooks/use-admin-resource";
import { useSidesFlipped } from "@/hooks/use-sides-flipped";
import { useRealtimeInvalidation } from "@/hooks/use-realtime-invalidation";
import {
  saveScorerCourt,
  savedScorerCourt,
  scorerApi,
  scorerDeviceId,
  type ScorerCourtChoice,
} from "@/lib/api/scorer";
import { rubberTitle } from "@/lib/team-tie";
import { turnLabel } from "@/lib/schedule-slot";

/**
 * The court phone's home screen. The phone is set up once for one court; from then on
 * it shows that court's live match, or the next one to play there with a single
 * "Mulai" button. Everything else — schedule, courts, rules — is the organiser's.
 */
export function CourtQueueView() {
  const { api } = useAuth();
  const courts = useAdminResource(
    () => scorerApi.courts(api).then((result) => result.data),
    [api],
  );
  useRetryWhileUnreachable(courts);
  const [choice, setChoice] = useState<ScorerCourtChoice | null>(null);
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    setChoice(savedScorerCourt());
    setRestored(true);
  }, []);

  function choose(next: ScorerCourtChoice | null) {
    saveScorerCourt(next);
    setChoice(next);
  }

  if (!restored || (courts.data === null && courts.loading))
    return <LoadingState label="Memuat lapangan…" />;
  if (courts.data === null)
    return (
      <div className="space-y-3">
        <ErrorState
          title="Lapangan tidak bisa dimuat"
          description={errorMessage(courts.error)}
        />
        <Button onClick={() => void courts.reload()}>Coba lagi</Button>
      </div>
    );

  const tournament = choice
    ? courts.data.find((item) => item.id === choice.tournamentId)
    : undefined;
  const court = tournament?.courts.find((item) => item.id === choice?.courtId);
  if (!tournament || !court)
    return <CourtPicker tournaments={courts.data} onChoose={choose} />;
  return (
    <CourtQueue
      tournament={tournament}
      court={court}
      onChangeCourt={() => choose(null)}
    />
  );
}

function CourtPicker({
  tournaments,
  onChoose,
}: {
  tournaments: ScorerTournamentCourts[];
  onChoose: (choice: ScorerCourtChoice) => void;
}) {
  if (tournaments.length === 0)
    return (
      <EmptyState
        title="Belum ada lapangan"
        description="Belum ada turnamen aktif dengan lapangan di komunitas akun ini. Minta panitia menambahkan lapangan di pengaturan turnamen."
      />
    );
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <p className="text-xs font-bold uppercase tracking-widest text-brand-700">
          Mode wasit
        </p>
        <h1 className="mt-2 text-2xl font-black tracking-tight text-slate-950">
          Pilih lapangan HP ini
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Cukup sekali. Pertandingan di lapangan ini akan muncul berurutan
          sesuai jadwal.
        </p>
        <Button asChild variant="outline" className="mt-4 rounded-xl bg-white">
          <a href="/monitor/tv" target="_blank" rel="noopener">
            <MonitorPlay aria-hidden="true" className="size-4" />
            Buka monitor skor
          </a>
        </Button>
      </div>
      {tournaments.map((tournament) => (
        <section
          key={tournament.id}
          className="space-y-3"
          aria-label={tournament.name}
        >
          <h2 className="font-bold text-slate-900">{tournament.name}</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {tournament.courts.map((court) => (
              <Button
                key={court.id}
                variant="outline"
                disabled={court.status === "UNAVAILABLE"}
                className="h-auto min-h-20 flex-col gap-1 rounded-2xl border-slate-200 bg-white text-base font-bold shadow-sm hover:border-brand-300 hover:bg-brand-50"
                onClick={() =>
                  onChoose({ tournamentId: tournament.id, courtId: court.id })
                }
              >
                <MapPin aria-hidden="true" className="size-5 text-brand-700" />
                {court.name}
                {court.status === "UNAVAILABLE" ? (
                  <span className="text-xs font-normal text-slate-500">
                    Ditutup
                  </span>
                ) : null}
              </Button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function CourtQueue({
  tournament,
  court,
  onChangeCourt,
}: {
  tournament: ScorerTournamentCourts;
  court: ScorerTournamentCourts["courts"][number];
  onChangeCourt: () => void;
}) {
  const { api } = useAuth();
  const router = useRouter();
  const queue = useAdminResource(
    () =>
      scorerApi
        .queue(api, tournament.id, court.id)
        .then((result) => result.data),
    [api, tournament.id, court.id],
  );
  useRealtimeInvalidation({ scope: "TOURNAMENT", id: tournament.id }, () => {
    void queue.reload();
  });
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const timeOf = (iso: string | null) =>
    iso
      ? new Date(iso).toLocaleTimeString("id-ID", {
          hour: "2-digit",
          minute: "2-digit",
          timeZone: resolveTimeZone(tournament.timezone),
        })
      : "Jam belum ditentukan";

  async function start(match: ScorerMatchSummary) {
    setPending(true);
    setFailure(null);
    try {
      await scorerApi.start(api, match.id, match.revision);
      router.push(`/scorer/matches/${match.id}`);
    } catch (cause) {
      setFailure(errorMessage(cause));
      void queue.reload();
    } finally {
      setPending(false);
    }
  }

  const [current, ...upcoming] = queue.data ?? [];
  const device = scorerDeviceId();

  return (
    <div className="mx-auto max-w-2xl space-y-4 sm:space-y-5">
      <div className="flex items-center justify-between gap-2 sm:flex-wrap sm:gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-bold uppercase tracking-widest text-brand-700">
            {tournament.name}
          </p>
          <h1 className="mt-1 flex items-center gap-1.5 text-xl font-black tracking-tight text-slate-950 sm:gap-2 sm:text-2xl">
            <MapPin aria-hidden="true" className="size-5 shrink-0 text-brand-700 sm:size-6" />
            <span className="truncate">{court.name}</span>
          </h1>
        </div>
        {/* Icons only on a phone, so "Mulai" below fits on the screen. */}
        <div className="flex shrink-0 gap-1.5 sm:flex-wrap sm:gap-2">
          <Button
            variant="outline"
            className="rounded-xl bg-white px-3 sm:px-4"
            title="Muat ulang"
            disabled={queue.loading}
            onClick={() => void queue.reload()}
          >
            <RefreshCw
              aria-hidden="true"
              className={`size-4 ${queue.loading ? "motion-safe:animate-spin" : ""}`}
            />
            <span className="sr-only sm:not-sr-only">Muat ulang</span>
          </Button>
          <Button
            variant="outline"
            className="rounded-xl bg-white px-3 sm:px-4"
            title="Ganti lapangan"
            onClick={onChangeCourt}
          >
            <Repeat aria-hidden="true" className="size-4" />
            <span className="sr-only sm:not-sr-only">Ganti lapangan</span>
          </Button>
          {/* Choose one court or all courts without selecting the tournament again. */}
          <Button asChild variant="outline" className="rounded-xl bg-white px-3 sm:px-4" title="Buka monitor skor">
            <a href={`/monitor/tv?tournamentId=${tournament.id}`} target="_blank" rel="noopener">
              <MonitorPlay aria-hidden="true" className="size-4" />
              <span className="sr-only sm:not-sr-only">Buka monitor skor</span>
            </a>
          </Button>
        </div>
      </div>

      <Feedback error={failure} success={null} />

      {queue.data === null && queue.loading ? (
        <LoadingState label="Memuat antrean…" />
      ) : null}
      {queue.data === null && queue.error ? (
        <ErrorState
          title="Antrean tidak bisa dimuat"
          description={errorMessage(queue.error)}
        />
      ) : null}
      {queue.data?.length === 0 ? (
        <EmptyState
          title="Menunggu panggilan"
          description="Belum ada pertandingan untuk lapangan ini. Begitu meja pertandingan memanggil partai ke sini (atau panitia menjadwalkannya), partai itu langsung muncul."
        />
      ) : null}

      {current ? (
        <Card
          className={`overflow-clip rounded-3xl shadow-lg shadow-slate-900/5 ${current.status === "IN_PROGRESS" ? "border-brand-300 ring-1 ring-brand-100" : "border-white"}`}
        >
          <CardHeader className="gap-1 bg-gradient-to-br from-brand-50 to-white px-4 py-3 sm:gap-1.5 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge
                variant={
                  current.status === "IN_PROGRESS" ? "default" : "secondary"
                }
                className="gap-1.5"
              >
                {current.status === "IN_PROGRESS" ? (
                  <>
                    <Activity
                      aria-hidden="true"
                      className="size-3.5 motion-safe:animate-pulse"
                    />
                    Sedang berlangsung
                  </>
                ) : current.calledAt ? (
                  "Dipanggil ke lapangan ini"
                ) : (
                  "Pertandingan berikutnya"
                )}
              </Badge>
              <span className={`items-center gap-1 text-sm font-semibold tabular-nums text-slate-700 ${current.scheduledAt || turnLabel(current) ? "flex" : "hidden sm:flex"}`}>
                <CalendarClock
                  aria-hidden="true"
                  className="size-4 text-brand-700"
                />
                {turnLabel(current) ?? timeOf(current.scheduledAt)}
              </span>
            </div>
            {/* One line for what is being played: category, then round. */}
            <CardTitle className="text-sm leading-snug sm:text-base">
              {current.context.category.name}
              <span aria-hidden="true" className="font-normal text-slate-400"> · </span>
              <span className="font-normal text-slate-500">{matchTitle(current)}</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 p-3 sm:space-y-4 sm:p-5">
            {/* On a phone the opening words name both sides already; "Mulai" stays in view. */}
            <div className={current.status === "IN_PROGRESS" || current.relay ? undefined : "hidden sm:block"}>
              <Teams match={current} />
            </div>
            {current.status === "IN_PROGRESS" ? (
              <>
                {current.scorerDeviceId && current.scorerDeviceId !== device ? (
                  <p className="flex items-start gap-2 rounded-xl bg-amber-50 p-2.5 text-xs text-amber-900 sm:p-3 sm:text-sm">
                    <Smartphone
                      aria-hidden="true"
                      className="mt-0.5 size-4 shrink-0"
                    />
                    Pertandingan ini sedang dicatat dari HP lain. Buka untuk
                    melihat skor, atau ambil alih jika HP tersebut tidak dipakai
                    lagi.
                  </p>
                ) : null}
                <Button
                  asChild
                  size="lg"
                  className="min-h-14 w-full rounded-2xl text-lg font-bold"
                >
                  <Link href={`/scorer/matches/${current.id}`}>
                    Lanjutkan pencatatan
                    <ArrowRight aria-hidden="true" className="size-5" />
                  </Link>
                </Button>
              </>
            ) : (
              <>
                {current.kind === "RUBBER" &&
                current.context.lineup === null ? (
                  <p className="rounded-xl bg-amber-50 p-2.5 text-xs text-amber-900 sm:p-3 sm:text-sm">
                    Susunan pemain partai ini belum diisi panitia. Minta panitia
                    mengisinya dulu.
                  </p>
                ) : null}
                {current.relay ? null : <QueueOpening key={current.id} match={current} />}
                {/* A relay starts with its first segment's players, chosen on the match screen. */}
                {current.relay ? (
                  <Button
                    asChild
                    size="lg"
                    className="min-h-14 w-full rounded-2xl text-lg font-bold"
                  >
                    <Link href={`/scorer/matches/${current.id}`}>
                      Isi susunan pemain
                      <ArrowRight aria-hidden="true" className="size-5" />
                    </Link>
                  </Button>
                ) : (
                /* Stays above the phone's bottom menu however long the names are. */
                <Button
                  size="lg"
                  className="sticky bottom-24 z-10 min-h-14 w-full rounded-2xl text-xl font-black shadow-lg sm:static sm:shadow-none"
                  disabled={
                    pending ||
                    (current.kind === "RUBBER" &&
                      current.context.lineup === null)
                  }
                  onClick={() => void start(current)}
                >
                  <Play aria-hidden="true" className="size-6" />
                  {pending ? "Memulai…" : "Mulai"}
                </Button>
                )}
              </>
            )}
          </CardContent>
        </Card>
      ) : null}

      {upcoming.length > 0 ? (
        <section aria-label="Antrean berikutnya" className="space-y-2">
          <h2 className="px-1 text-sm font-bold text-slate-700">Setelah ini</h2>
          <ol className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {upcoming.map((match) => (
              <li
                key={match.id}
                className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 p-3 text-sm"
              >
                <span className="w-14 font-bold tabular-nums text-slate-900">
                  {(turnLabel(match)?.replace("Giliran ", "") ?? timeOf(match.scheduledAt)).replace(
                    "Jam belum ditentukan",
                    "–",
                  )}
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-medium text-slate-900">
                    {match.context.homeTeam?.displayName ?? "Belum ditentukan"}{" "}
                    vs{" "}
                    {match.context.awayTeam?.displayName ?? "Belum ditentukan"}
                  </span>
                  <span className="block truncate text-xs text-slate-500">
                    {match.context.category.name} · {matchTitle(match)}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </div>
  );
}

/** The opening words of the next match; its sides carry over to the scoring screen. */
function QueueOpening({ match }: { match: ScorerMatchSummary }) {
  const [flipped, flip] = useSidesFlipped(match.id);
  return <OpeningScript match={match} flipped={flipped} onFlip={flip} />;
}

function matchTitle(match: ScorerMatchSummary) {
  return match.kind === "RUBBER" && match.context.tie
    ? `${match.context.tie.roundLabel} · ${rubberTitle(match)}`
    : match.roundLabel;
}

function Teams({ match }: { match: ScorerMatchSummary }) {
  const lineup = match.context.lineup;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 rounded-2xl bg-slate-50 px-3 py-3 text-center sm:gap-3 sm:p-4">
      <div className="min-w-0 break-words">
        <p className="text-sm font-bold leading-snug text-slate-900 sm:text-base">
          {match.context.homeTeam?.displayName ?? "Belum ditentukan"}
        </p>
        {lineup ? (
          <p className="mt-1 text-xs text-slate-500">
            {lineup.home.join(" / ")}
          </p>
        ) : null}
        {match.status === "IN_PROGRESS" ? (
          <p className="mt-1 text-2xl font-black tabular-nums text-brand-800 sm:text-3xl">
            {match.homeSetsWon}
          </p>
        ) : null}
      </div>
      <span className="text-xs font-semibold uppercase text-slate-400">vs</span>
      <div className="min-w-0 break-words">
        <p className="text-sm font-bold leading-snug text-slate-900 sm:text-base">
          {match.context.awayTeam?.displayName ?? "Belum ditentukan"}
        </p>
        {lineup ? (
          <p className="mt-1 text-xs text-slate-500">
            {lineup.away.join(" / ")}
          </p>
        ) : null}
        {match.status === "IN_PROGRESS" ? (
          <p className="mt-1 text-2xl font-black tabular-nums text-brand-800 sm:text-3xl">
            {match.awaySetsWon}
          </p>
        ) : null}
      </div>
    </div>
  );
}
