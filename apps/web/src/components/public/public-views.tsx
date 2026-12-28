import { resolveTimeZone } from "@tournament/contracts";
import { RelayScoreboard } from "@/components/public/relay-scoreboard";
import { MatchClock } from "@/components/match-clock";
import { PublicViewerCount } from "@/components/viewer-count";
import type {
  BracketView,
  CategoryDetail,
  CategoryStandings,
  Court,
  Group,
  MatchDetail,
  MatchSet,
  MatchSummary,
  ServiceState,
  Stage,
  Team,
  TournamentDetail,
  TournamentSummary,
} from "@tournament/contracts";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Check,
  ClipboardList,
  Clock3,
  LayoutGrid,
  MapPin,
  Medal,
  Trophy,
  Users,
} from "lucide-react";
import Link from "next/link";

import { PublicMatchFilters } from "@/components/public/public-match-filters";
import { CourtLines, Shuttlecock } from "@/components/public/court-art";
import { Badge } from "@/components/ui/badge";
import { LinkPending } from "@/components/ui/link-pending";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/states";
import { dateRange, parseDate } from "@/lib/dates";
import {
  categoryStatusLabel,
  competitionFormatLabel,
  categoryKindLabel,
  matchStatusLabel,
  qualificationStatusLabel,
  stageStatusLabel,
  tournamentStatusLabel,
} from "@/lib/labels";
import {
  inPlayOrder,
  isTie,
  scoreUnit,
  lineupNames,
  rubberStatus,
  rubberTitle,
  scoreOf,
  showsScore,
} from "@/lib/team-tie";
import { hasCardScore, liveScoreFields } from "@/lib/live-score";
import { longDay } from "@/lib/export/competition-export";
import { compareSchedule, turnLabel } from "@/lib/schedule-slot";

/** "Sabtu, 12 Desember 2026 · Giliran #1" for a match given a day but no time. */
function scheduleWithoutTime(match: { scheduledAt?: string | null; scheduledDay?: string | null; turn?: number | null }): string {
  const turn = turnLabel(match);
  return turn ? `${longDay(match.scheduledDay!)} · ${turn}` : "Jam belum dijadwalkan";
}

/** Every status a public badge can show (tournament, category, stage, group, match), in Indonesian. */
const STATUS_LABEL: Record<string, string> = {
  ...stageStatusLabel,
  ...tournamentStatusLabel,
  ...categoryStatusLabel,
  ...matchStatusLabel,
  // Shared by tournaments, groups and matches.
  IN_PROGRESS: "Berlangsung",
};

/** The public projection has no configuration, so the format is read from which stages it summarises. */
function formatText(category: CategoryDetail): string {
  if (category.formatSummary.groupStage === null)
    return competitionFormatLabel.KNOCKOUT_ONLY;
  return category.formatSummary.knockout === null
    ? competitionFormatLabel.GROUP_ONLY
    : competitionFormatLabel.GROUP_KNOCKOUT;
}

const CATEGORY_SECTION_LABEL: Record<string, string> = {
  overview: "Ringkasan",
  groups: "Grup",
  standings: "Klasemen",
  matches: "Pertandingan",
  bracket: "Bagan",
};

export function TournamentsHero() {
  return (
    <header className="mb-7 border-b border-slate-200 sm:mb-8">
      <p className="text-xs font-semibold uppercase tracking-widest text-brand-700">
        Bulu tangkis
      </p>
      <h1 className="text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">
        Live turnamen
      </h1>
      <p className="max-w-2xl text-sm leading-relaxed text-slate-600">
        Ikuti skor langsung, cek jadwal turnamen mendatang, dan lihat hasil
        turnamen yang sudah selesai.
      </p>
    </header>
  );
}

const STATUS_DOT: Partial<Record<TournamentSummary["status"], string>> = {
  IN_PROGRESS: "bg-brand-400 motion-safe:animate-pulse",
  REGISTRATION_OPEN: "bg-accent-400",
  COMPLETED: "bg-slate-300",
  CANCELLED: "bg-red-400",
};

const BANNER_GRADIENTS = [
  "from-brand-600 to-brand-900",
  "from-brand-800 to-slate-950",
  "from-brand-500 to-brand-800",
];

const TOURNAMENT_GROUPS: {
  id: string;
  title: string;
  description: string;
  statuses: TournamentSummary["status"][];
}[] = [
  {
    id: "berlangsung",
    title: "Sedang berlangsung",
    description: "Ikuti skor dan pertandingan yang sedang berjalan.",
    statuses: ["IN_PROGRESS"],
  },
  {
    id: "akan-datang",
    title: "Akan datang",
    description: "Cek tanggal, lokasi, dan informasi turnamen berikutnya.",
    statuses: ["DRAFT", "REGISTRATION_OPEN", "REGISTRATION_CLOSED"],
  },
  {
    id: "selesai",
    title: "Sudah selesai",
    description: "Lihat hasil akhir, klasemen, dan perjalanan para juara.",
    statuses: ["COMPLETED"],
  },
  {
    id: "dibatalkan",
    title: "Dibatalkan",
    description: "Turnamen yang dibatalkan oleh panitia.",
    statuses: ["CANCELLED"],
  },
];

export function TournamentList({
  tournaments,
}: {
  tournaments: TournamentSummary[];
}) {
  const groups = TOURNAMENT_GROUPS.map((group) => ({
    ...group,
    tournaments: tournaments
      .filter((tournament) => group.statuses.includes(tournament.status))
      .sort((a, b) => {
        const aDate = parseDate(
          group.id === "selesai" ? a.endDate : a.startDate,
        )?.getTime();
        const bDate = parseDate(
          group.id === "selesai" ? b.endDate : b.startDate,
        )?.getTime();
        if (aDate === undefined)
          return bDate === undefined ? a.name.localeCompare(b.name) : 1;
        if (bDate === undefined) return -1;
        return (
          (group.id === "selesai" ? bDate - aDate : aDate - bDate) ||
          a.name.localeCompare(b.name)
        );
      }),
  })).filter((group) => group.tournaments.length > 0);

  return (
    <section id="daftar-turnamen" className="scroll-mt-24">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold tracking-tight text-slate-950">
          Daftar turnamen
        </h2>
        <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-slate-600 ring-1 ring-slate-200">
          {tournaments.length} turnamen
        </span>
      </div>
      {tournaments.length === 0 ? (
        <EmptyState
          title="Belum ada turnamen"
          description="Turnamen akan tampil di sini setelah dipublikasikan oleh panitia."
        />
      ) : (
        <div className="space-y-9">
          {groups.map((group) => (
            <section key={group.id} aria-labelledby={"turnamen-" + group.id}>
              <div className="mb-4">
                <div className="flex flex-wrap items-center gap-2">
                  {group.id === "berlangsung" && (
                    <span
                      aria-hidden="true"
                      className="size-2 rounded-full bg-brand-500 motion-safe:animate-pulse"
                    />
                  )}
                  <h3
                    id={"turnamen-" + group.id}
                    className="text-base font-semibold text-slate-900"
                  >
                    {group.title}
                  </h3>
                  <Badge variant="secondary">{group.tournaments.length}</Badge>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">
                  {group.description}
                </p>
              </div>
              <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {group.tournaments.map((tournament, index) => (
                  <TournamentCard
                    key={tournament.id}
                    tournament={tournament}
                    gradient={BANNER_GRADIENTS[index % BANNER_GRADIENTS.length]}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}

function TournamentCard({
  tournament,
  gradient,
}: {
  tournament: TournamentSummary;
  gradient: string;
}) {
  const start = parseDate(tournament.startDate);
  return (
    <Link
      href={`/tournaments/${tournament.slug}`}
      aria-label={`Lihat turnamen ${tournament.name}`}
      className="group relative flex flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm transition-all duration-300 hover:-translate-y-1 hover:shadow-xl hover:shadow-brand-900/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
    >
      <div
        className={`relative h-40 overflow-hidden bg-gradient-to-br ${gradient}`}
      >
        <CourtLines className="absolute inset-x-6 top-1/2 w-[calc(100%-3rem)] -translate-y-1/2 text-white/25 transition-transform duration-500 group-hover:scale-105" />
        <Shuttlecock className="absolute right-5 bottom-3 size-12 text-white/90 drop-shadow-md transition-transform duration-500 group-hover:-translate-y-1 group-hover:rotate-12" />
        <span className="absolute top-4 left-4 inline-flex items-center gap-1.5 rounded-full bg-white/95 px-2.5 py-1 text-xs font-semibold text-slate-800 shadow-sm">
          <span
            className={`size-1.5 rounded-full ${STATUS_DOT[tournament.status] ?? "bg-slate-400"}`}
          />
          {STATUS_LABEL[tournament.status] ?? tournament.status}
        </span>
        {start ? (
          <div className="absolute top-4 right-4 w-14 overflow-hidden rounded-xl bg-white text-center shadow-md">
            <p className="bg-accent-400 py-0.5 text-[10px] font-bold uppercase text-slate-950">
              {start.toLocaleDateString("id-ID", {
                month: "short",
                timeZone: "UTC",
              })}
            </p>
            <p className="py-1 text-xl font-black leading-none text-slate-950">
              {start.getUTCDate()}
            </p>
          </div>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col p-5">
        <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">
          {tournament.organizerName ?? "Panitia turnamen"}
        </p>
        <h3 className="mt-1 text-lg font-bold leading-snug tracking-tight text-slate-950">
          {tournament.name}
        </h3>
        <div className="mt-4 space-y-2 text-sm text-slate-600">
          <p className="flex items-center gap-2.5">
            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500">
              <CalendarDays className="size-4" />
            </span>
            {dateRange(tournament.startDate, tournament.endDate)}
          </p>
          <p className="flex items-center gap-2.5">
            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500">
              <MapPin className="size-4" />
            </span>
            <span className="line-clamp-1">
              {tournament.venue ?? "Tempat akan diumumkan"}
            </span>
          </p>
        </div>
        <div className="mt-auto flex items-center justify-between border-t border-slate-100 pt-4 text-sm font-semibold">
          <span className="text-slate-950">Lihat turnamen</span>
          <span className="grid size-8 place-items-center rounded-full bg-slate-100 text-slate-700 transition-colors group-hover:bg-brand-700 group-hover:text-white">
            <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
          </span>
        </div>
      </div>
      <LinkPending />
    </Link>
  );
}

export function TournamentHero({
  tournament,
  categories = [],
}: {
  tournament: TournamentDetail;
  categories?: Pick<CategoryDetail, "id" | "name">[];
}) {
  return (
    <header className="mb-5 grid overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      <div className="bg-gradient-to-br from-brand-50/70 via-white to-slate-50 p-5 sm:p-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <Button asChild size="sm" className="min-h-11 gap-2 rounded-xl  bg-white text-brand-800 hover:bg-brand-50">
            <Link href="/tournaments">
              <ArrowLeft aria-hidden="true" className="size-4" />
              Kembali
            </Link>
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            <PublicViewerCount tournamentId={tournament.id} />
            <StatusBadge status={tournament.status} />
          </div>
        </div>
        <h1 className="max-w-4xl break-words text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
          {tournament.name}
        </h1>
        <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm text-slate-600">
          <p className="flex items-center gap-2">
            <CalendarDays
              aria-hidden="true"
              className="size-4 shrink-0 text-brand-700"
            />
            {dateRange(tournament.startDate, tournament.endDate)}
          </p>
          {tournament.venue && (
            <p className="flex items-center gap-2">
              <MapPin
                aria-hidden="true"
                className="size-4 shrink-0 text-brand-700"
              />
              {tournament.venue}
            </p>
          )}
        </div>
      </div>
      {categories.length > 0 && (
        <nav
          aria-label="Kategori turnamen"
          className="flex flex-col justify-center border-t border-slate-100 p-5 sm:px-6 lg:border-t-0 lg:border-l"
        >
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-sm font-semibold text-slate-800">
              {categories.length} kategori
            </h2>
            <p className="text-xs text-slate-500">
              Pilih kategori untuk melihat pertandingan, klasemen, dan bagan.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {categories.map((category) => (
              <Link
                key={category.id}
                href={
                  "/tournaments/" + tournament.slug + "/category/" + category.id
                }
                className="group inline-flex min-h-11 items-center gap-3 rounded-xl border border-brand-200 bg-brand-50/40 px-4 py-2 text-sm font-semibold text-brand-800 shadow-sm motion-safe:transition-colors hover:border-brand-600 hover:bg-brand-700 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2"
              >
                <LayoutGrid aria-hidden="true" className="size-4 shrink-0" />
                <span>{category.name}</span>
                <ArrowRight
                  aria-hidden="true"
                  className="size-4 shrink-0 motion-safe:transition-transform group-hover:translate-x-0.5"
                />
              </Link>
            ))}
          </div>
        </nav>
      )}
    </header>
  );
}

export function TournamentNavigation({
  slug,
  active,
}: {
  slug: string;
  active: string;
}) {
  const links = [
    {
      key: "overview",
      label: "Ringkasan",
      href: `/tournaments/${slug}`,
      icon: Trophy,
    },
    {
      key: "categories",
      icon: LayoutGrid,
      label: "Kategori",
      href: `/tournaments/${slug}/categories`,
    },
    {
      key: "matches",
      icon: Activity,
      label: "Pertandingan",
      href: `/tournaments/${slug}/matches`,
    },
    {
      key: "results",
      label: "Hasil",
      href: `/tournaments/${slug}/results`,
      icon: Medal,
    },
  ];
  return (
    <nav
      aria-label="Bagian turnamen"
      className="scrollbar-none mb-6 flex gap-1 overflow-x-auto rounded-2xl border border-white bg-white/80 p-2 shadow-lg shadow-slate-900/5 motion-safe:animate-fade-up sm:gap-2"
    >
      {links.map((item) => (
        <Link
          key={item.key}
          href={item.href}
          aria-current={active === item.key ? "page" : undefined}
          className={`group flex min-h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 py-3 text-sm font-semibold transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 sm:flex-1 motion-reduce:transition-none ${active === item.key ? "bg-brand-800 text-white shadow-md shadow-brand-950/20" : "text-slate-500 hover:bg-brand-50 hover:text-brand-800"}`}
        >
          <item.icon
            aria-hidden="true"
            className="size-4 motion-safe:transition-transform motion-safe:duration-200 motion-safe:group-hover:-translate-y-0.5"
          />
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

export function TournamentOverview({
  tournament,
  categories,
}: {
  tournament: TournamentDetail;
  categories: CategoryDetail[];
}) {
  const details = [
    {
      label: "Tanggal",
      value: dateRange(tournament.startDate, tournament.endDate),
      icon: CalendarDays,
    },
    {
      label: "Tempat",
      value: tournament.venue ?? "Akan diumumkan",
      icon: MapPin,
    },
    {
      label: "Penyelenggara",
      value: tournament.organizerName ?? "Tidak dicantumkan",
      icon: Users,
    },
    { label: "Zona waktu", value: tournament.timezone, icon: Clock3 },
  ];
  return (
    <div className="grid gap-5 lg:grid-cols-[1.2fr_0.8fr]">
      <Card className="rounded-3xl border-white shadow-lg shadow-slate-900/5 motion-safe:animate-fade-up">
        <CardHeader className="gap-2 p-6 sm:p-8">
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-brand-700">
            Detail acara
          </p>
          <CardTitle>Informasi turnamen</CardTitle>
          <CardDescription>
            Waktu, lokasi, dan penyelenggara dalam satu tempat.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5 px-6 pb-6 sm:grid-cols-2 sm:px-8 sm:pb-8">
          {details.map((detail) => (
            <div key={detail.label} className="flex min-w-0 items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-brand-100/70">
                <detail.icon aria-hidden="true" className="size-4" />
              </span>
              <div className="min-w-0 break-words">
                <Info label={detail.label} value={detail.value} />
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
      <Card className="relative isolate flex flex-col overflow-hidden rounded-3xl border-brand-900 bg-gradient-to-br from-brand-900 to-slate-950 text-white shadow-xl shadow-brand-950/15 motion-safe:animate-fade-up motion-safe:[animation-delay:100ms]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-12 -top-10 -z-10 size-56 text-white/5"
        >
          <CourtLines className="size-full rotate-12" />
        </div>
        <CardHeader className="p-6 sm:p-8">
          <p className="mb-1 text-xs font-bold uppercase tracking-[0.18em] text-brand-300">
            Arena turnamen
          </p>
          <CardTitle className="text-white">Kompetisi</CardTitle>
          <CardDescription className="text-brand-100/80">
            Kategori dan lapangan yang dipublikasikan.
          </CardDescription>
        </CardHeader>
        <CardContent className="mt-auto grid grid-cols-2 gap-3 px-6 pb-6 sm:px-8 sm:pb-8">
          {[
            { label: "Kategori", value: categories.length, icon: LayoutGrid },
            {
              label: "Lapangan",
              value: tournament.courts.length,
              icon: MapPin,
            },
          ].map((stat) => (
            <div
              key={stat.label}
              className="rounded-2xl border border-white/10 bg-white/5 p-4"
            >
              <stat.icon
                aria-hidden="true"
                className="mb-3 size-5 text-accent-300"
              />
              <p className="text-4xl font-bold tracking-tight tabular-nums">
                {stat.value}
              </p>
              <p className="mt-1 text-sm text-brand-100/80">{stat.label}</p>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

export function CategoryCards({
  slug,
  categories,
}: {
  slug: string;
  categories: CategoryDetail[];
}) {
  if (categories.length === 0)
    return (
      <EmptyState
        title="Belum ada kategori"
        description="Kategori pertandingan belum dipublikasikan."
      />
    );
  return (
    <div className="grid gap-5 md:grid-cols-2">
      {categories.map((category, index) => (
        <Card
          key={category.id}
          style={{ animationDelay: `${Math.min(index, 5) * 60}ms` }}
          className="group relative flex min-w-0 flex-col overflow-hidden rounded-3xl border-slate-200/80 shadow-lg shadow-slate-900/5 transition-shadow duration-300 hover:shadow-xl hover:shadow-brand-900/15 focus-within:ring-2 focus-within:ring-brand-500 motion-safe:animate-fade-up motion-reduce:transition-none"
        >
          <div
            aria-hidden="true"
            className="h-1 bg-gradient-to-r from-brand-700 via-brand-400 to-accent-300"
          />
          <CardHeader className="gap-5 bg-gradient-to-br from-brand-50/70 via-white to-white">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="grid size-12 place-items-center rounded-2xl border border-brand-100 bg-white text-brand-700 shadow-sm motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:-rotate-6 motion-safe:group-hover:scale-105">
                <Shuttlecock aria-hidden="true" className="size-7" />
              </span>
              <StatusBadge status={category.status} />
            </div>
            <div className="min-w-0">
              <p className="mb-1 text-xs font-bold uppercase tracking-widest text-brand-700">
                {category.code}
              </p>
              <CardTitle className="break-words text-xl">
                {category.name}
              </CardTitle>
              <CardDescription className="mt-2">
                {categoryKindLabel(category)} · {formatText(category)}
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col gap-5">
            <div className="space-y-3 rounded-2xl border border-slate-100 bg-slate-50/80 p-4">
              <p className="flex items-start gap-2.5 text-sm text-slate-600">
                <Trophy
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-brand-700"
                />
                {category.formatSummary.scoring}
              </p>
              <p className="flex items-center gap-2.5 text-sm font-medium text-slate-700">
                <Users
                  aria-hidden="true"
                  className="size-4 shrink-0 text-brand-700"
                />
                {category.confirmedTeams} tim terkonfirmasi
              </p>
            </div>
            <Button
              asChild
              variant="outline"
              className="mt-auto min-h-11 w-full justify-between rounded-xl border-brand-200 bg-white text-brand-800 hover:border-brand-700 hover:bg-brand-700 hover:text-white motion-reduce:transition-none"
            >
              <Link href={`/tournaments/${slug}/category/${category.id}`}>
                Buka kategori
                <ArrowRight
                  aria-hidden="true"
                  className="size-4 motion-safe:transition-transform motion-safe:duration-200 motion-safe:group-hover:translate-x-1"
                />
              </Link>
            </Button>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export function CategoryHeader({
  tournament,
  category,
  active,
}: {
  tournament: TournamentDetail;
  category: CategoryDetail;
  active: string;
}) {
  const root = `/tournaments/${tournament.slug}/category/${category.id}`;
  // An imported (PBSI) schedule keeps groups, standings and bracket in Tournament
  // Planner; here it is only played and scored live.
  const sections = category.scheduleSource === "IMPORT"
    ? [{ key: "matches", icon: Activity }]
    : [
        { key: "matches", icon: Activity },
        { key: "groups", icon: Users },
        { key: "standings", icon: Medal },
        { key: "bracket", icon: Trophy },
      ];
  return (
    <>
      <div className="mb-6 motion-safe:animate-fade-up">
        <Link
          href={`/tournaments/${tournament.slug}`}
          className="inline-flex rounded-lg text-sm font-semibold text-brand-800 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          ← {tournament.name}
        </Link>
        <div className="mt-5 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-brand-700">
              {category.code}
            </p>
            <h1 className="mt-2 break-words text-3xl font-black tracking-tight sm:text-4xl">
              {category.name}
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-slate-500 sm:text-base">
              {categoryKindLabel(category)} · {formatText(category)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PublicViewerCount tournamentId={tournament.id} />
            <StatusBadge status={category.status} />
          </div>
        </div>
      </div>
      <nav
        aria-label="Bagian kategori"
        className="scrollbar-none mb-6 flex gap-1 overflow-x-auto rounded-2xl border border-white bg-white/80 p-2 shadow-lg shadow-slate-900/5 motion-safe:animate-fade-up sm:gap-2"
      >
        {sections.map((section) => (
          <Link
            key={section.key}
            href={section.key === "overview" ? root : `${root}/${section.key}`}
            aria-current={active === section.key ? "page" : undefined}
            className={`group flex min-h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 py-3 text-sm font-semibold transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 sm:flex-1 motion-reduce:transition-none ${active === section.key ? "bg-brand-800 text-white shadow-md shadow-brand-950/20" : "text-slate-500 hover:bg-brand-50 hover:text-brand-800"}`}
          >
            <section.icon
              aria-hidden="true"
              className="size-4 motion-safe:transition-transform motion-safe:duration-200 motion-safe:group-hover:-translate-y-0.5"
            />
            {CATEGORY_SECTION_LABEL[section.key]}
          </Link>
        ))}
      </nav>
    </>
  );
}

export function CategoryOverview({
  category,
  teams,
  stages,
}: {
  category: CategoryDetail;
  teams: Team[];
  stages: Stage[];
}) {
  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-3">
        {[
          {
            title: "Penilaian",
            value: category.formatSummary.scoring,
            icon: ClipboardList,
          },
          {
            title: "Fase grup",
            value: category.formatSummary.groupStage ?? "Tidak dipakai",
            icon: Users,
          },
          {
            title: "Sistem gugur",
            value: category.formatSummary.knockout ?? "Tidak dipakai",
            icon: Trophy,
          },
        ].map((item, index) => (
          <Card
            key={item.title}
            style={{ animationDelay: `${index * 70}ms` }}
            className={`rounded-3xl shadow-lg motion-safe:animate-fade-up ${index === 0 ? "border-brand-900 bg-gradient-to-br from-brand-900 to-slate-950 text-white shadow-brand-950/15" : "border-white shadow-slate-900/5"}`}
          >
            <CardHeader className="gap-4">
              <span
                className={`grid size-11 place-items-center rounded-2xl ${index === 0 ? "bg-white/10 text-accent-300 ring-1 ring-white/10" : "bg-brand-50 text-brand-700 ring-1 ring-brand-100"}`}
              >
                <item.icon aria-hidden="true" className="size-5" />
              </span>
              <div>
                <CardTitle>{item.title}</CardTitle>
                <CardDescription
                  className={`mt-2 leading-relaxed ${index === 0 ? "text-brand-100/80" : "text-slate-500"}`}
                >
                  {item.value}
                </CardDescription>
              </div>
            </CardHeader>
          </Card>
        ))}
      </div>
      <Card className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5 motion-safe:animate-fade-up">
        <CardHeader className="gap-2 border-b border-slate-100 bg-gradient-to-r from-brand-50/70 to-white sm:p-8">
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-brand-700">
            Alur pertandingan
          </p>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle className="text-xl">Babak kompetisi</CardTitle>
            <span className="rounded-full border border-brand-100 bg-white px-3 py-1 text-xs font-semibold text-brand-800">
              {stages.filter((stage) => stage.status === "COMPLETED").length}{" "}
              dari {stages.length} babak selesai
            </span>
          </div>
          <CardDescription>
            Ikuti tahapan dan status setiap babak kategori ini.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-5 sm:p-8">
          {stages.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
              Babak belum dipublikasikan.
            </p>
          ) : (
            <ol aria-label="Urutan babak kompetisi">
              {[...stages]
                .sort((a, b) => a.sequence - b.sequence)
                .map((stage, index) => (
                  <li
                    key={stage.id}
                    aria-current={
                      stage.status === "ACTIVE" ? "step" : undefined
                    }
                    className="relative grid grid-cols-[2.5rem_minmax(0,1fr)] gap-3 pb-5 last:pb-0 sm:gap-5"
                  >
                    {index < stages.length - 1 ? (
                      <span
                        aria-hidden="true"
                        className="absolute bottom-0 left-5 top-10 w-px bg-brand-100"
                      />
                    ) : null}
                    <span
                      className={`relative z-10 grid size-10 place-items-center rounded-full text-sm font-bold ring-4 ring-white ${stage.status === "ACTIVE" ? "bg-brand-800 text-white shadow-lg shadow-brand-900/20" : stage.status === "COMPLETED" ? "bg-brand-100 text-brand-800" : "bg-slate-100 text-slate-500"}`}
                      aria-label={`Babak ${stage.sequence}`}
                    >
                      {stage.status === "COMPLETED" ? (
                        <Check aria-hidden="true" className="size-4" />
                      ) : (
                        stage.sequence
                      )}
                    </span>
                    <div
                      className={`min-w-0 rounded-2xl border p-4 sm:p-5 ${stage.status === "ACTIVE" ? "border-brand-200 bg-brand-50/70 shadow-md shadow-brand-900/5" : "border-slate-100 bg-slate-50/70"}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="mb-1 text-[10px] font-bold uppercase tracking-widest text-brand-700">
                            Tahap {stage.sequence}
                          </p>
                          <h4 className="break-words font-bold text-slate-900">
                            {stage.name}
                          </h4>
                          <p className="mt-1 text-sm text-slate-500">
                            {stage.type === "GROUP"
                              ? "Fase grup"
                              : "Sistem gugur"}
                          </p>
                        </div>
                        <StatusBadge status={stage.status} />
                      </div>
                      {stage.status === "ACTIVE" ? (
                        <p className="mt-4 flex items-center gap-2 border-t border-brand-100 pt-3 text-xs font-semibold text-brand-800">
                          <span
                            aria-hidden="true"
                            className="size-1.5 rounded-full bg-brand-600 motion-safe:animate-pulse"
                          />
                          Babak sedang berjalan
                        </p>
                      ) : null}
                    </div>
                  </li>
                ))}
            </ol>
          )}
        </CardContent>
      </Card>
      <TeamCards teams={teams} />
    </div>
  );
}

export function TeamCards({ teams }: { teams: Team[] }) {
  return (
    <Card className="rounded-3xl border-white shadow-lg shadow-slate-900/5 motion-safe:animate-fade-up">
      <CardHeader className="border-b border-slate-100 sm:p-8">
        <p className="mb-1 text-xs font-bold uppercase tracking-[0.18em] text-brand-700">
          Peserta kategori
        </p>
        <CardTitle className="flex items-center gap-3 text-xl">
          <span className="grid size-10 place-items-center rounded-xl bg-brand-50 text-brand-700">
            <Users aria-hidden="true" className="size-5" />
          </span>
          Tim dan peserta
        </CardTitle>
        <CardDescription>{teams.length} tim bertanding.</CardDescription>
      </CardHeader>
      <CardContent className="p-5 sm:p-8">
        {teams.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
            Belum ada tim yang dipublikasikan.
          </p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {teams.map((team, index) => (
              <div
                key={team.id}
                className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm transition-shadow duration-200 hover:shadow-lg hover:shadow-brand-900/10 motion-reduce:transition-none"
              >
                <div className="border-b border-slate-100 bg-gradient-to-br from-brand-50/80 to-white p-4 sm:p-5">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <span
                      aria-hidden="true"
                      className="grid size-10 place-items-center rounded-xl bg-white text-sm font-black tabular-nums text-brand-800 shadow-sm ring-1 ring-brand-100"
                    >
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    {team.seed ? (
                      <Badge
                        variant="secondary"
                        className="gap-1.5 bg-accent-100 text-slate-800"
                      >
                        <Medal aria-hidden="true" className="size-3.5" />
                        Unggulan {team.seed}
                      </Badge>
                    ) : null}
                  </div>
                  <h4 className="space-y-1 break-words text-lg font-bold leading-snug text-slate-900">
                    {team.roster !== null || team.members.length === 0
                      ? team.displayName
                      : team.members.map((member) => (
                          <span key={member.player.id} className="block">
                            {member.player.displayName ??
                              member.player.fullName}
                          </span>
                        ))}
                  </h4>
                </div>
                {team.roster !== null || team.clubName ? (
                  <div className="flex flex-1 flex-col p-4 sm:p-5">
                    {team.roster !== null ? (
                      <>
                        <p className="mb-3 text-[10px] font-bold uppercase tracking-widest text-slate-500">
                          Anggota skuad · {team.roster.length}
                        </p>
                        {team.roster.length ? (
                          <ul className="space-y-2.5">
                            {team.roster.map((member) => (
                              <li
                                key={member.player.id}
                                className="flex items-start gap-2.5 text-sm text-slate-700"
                              >
                                <span
                                  aria-hidden="true"
                                  className="mt-1.5 size-1.5 shrink-0 rounded-full bg-brand-300"
                                />
                                <span className="min-w-0 break-words">
                                  {member.player.displayName ??
                                    member.player.fullName}
                                </span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-sm text-slate-500">
                            Anggota belum diumumkan.
                          </p>
                        )}
                      </>
                    ) : null}
                    {team.clubName ? (
                      <div
                        className={
                          team.roster !== null
                            ? "mt-4 border-t border-slate-100 pt-3"
                            : "mt-auto"
                        }
                      >
                        <p className="flex items-start gap-2 text-xs text-slate-500">
                          <Users
                            aria-hidden="true"
                            className="size-3.5 shrink-0"
                          />
                          <span className="min-w-0 break-words">
                            {team.clubName}
                          </span>
                        </p>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function GroupsView({
  groups,
  teams,
  matches,
  slug,
}: {
  groups: Group[];
  teams: Team[];
  matches: MatchSummary[];
  slug: string;
}) {
  const names = teamNames(teams);
  if (groups.length === 0)
    return (
      <EmptyState
        title="Belum ada grup"
        description="Hasil undian grup kategori ini belum dipublikasikan."
      />
    );
  return (
    <div className="space-y-5">
      {groups.map((group, index) => (
        <Card
          key={group.id}
          style={{ animationDelay: `${Math.min(index, 5) * 70}ms` }}
          className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5 motion-safe:animate-fade-up"
        >
          <CardHeader className="border-b border-brand-100/60 bg-gradient-to-r from-brand-50 to-white p-5 sm:p-7">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3 sm:gap-4">
                <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-brand-800 text-white shadow-md shadow-brand-900/15">
                  <LayoutGrid aria-hidden="true" className="size-5" />
                </span>
                <div className="min-w-0">
                  <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.18em] text-brand-700">
                    Fase grup
                  </p>
                  <CardTitle className="break-words text-xl sm:text-2xl">
                    {group.name}
                  </CardTitle>
                </div>
              </div>
              <StatusBadge status={group.status} />
            </div>
          </CardHeader>
          <CardContent className="grid gap-6 p-5 sm:p-7 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-8">
            <section className="min-w-0" aria-label={`Peserta ${group.name}`}>
              <div className="mb-4 flex items-center justify-between gap-2">
                <h4 className="flex items-center gap-2 text-sm font-bold text-slate-800">
                  <Users aria-hidden="true" className="size-4 text-brand-700" />
                  Peserta grup
                </h4>
                <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold tabular-nums text-slate-600">
                  {group.memberships.length} peserta
                </span>
              </div>
              <p className="mb-3 text-xs text-slate-500">
                Nomor menunjukkan posisi undian dalam grup.
              </p>
              {group.memberships.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-5 text-sm text-slate-500">
                  Peserta grup belum diumumkan.
                </p>
              ) : (
                <ul className="space-y-2.5">
                  {group.memberships.map((membership) => (
                    <li
                      key={membership.teamId}
                      className="flex min-w-0 items-center gap-3 rounded-2xl border border-slate-100 bg-slate-50/70 p-3.5 transition-shadow hover:shadow-md hover:shadow-brand-900/5 motion-reduce:transition-none"
                    >
                      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-white text-sm font-bold tabular-nums text-brand-800 shadow-sm ring-1 ring-brand-100/70">
                        {membership.position}
                      </span>
                      <span className="min-w-0 break-words text-sm font-semibold leading-relaxed text-slate-800">
                        {names.get(membership.teamId) ?? "Tim tidak tersedia"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section
              className="min-w-0 border-t border-slate-100 pt-5 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0"
              aria-label={`Pertandingan ${group.name}`}
            >
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h4 className="flex items-center gap-2 text-sm font-bold text-slate-800">
                  <Activity
                    aria-hidden="true"
                    className="size-4 text-brand-700"
                  />
                  Pertandingan grup
                </h4>
                <span className="rounded-full bg-brand-50 px-2.5 py-1 text-xs font-semibold tabular-nums text-brand-800">
                  {matches.filter((match) => match.groupId === group.id).length}{" "}
                  pertandingan
                </span>
              </div>
              <PublicMatches
                matches={matches.filter((match) => match.groupId === group.id)}
                teams={teams}
                courts={[]}
                slug={slug}
                compact
              />
            </section>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export function StandingsView({
  standings,
  teams,
  relay = false,
}: {
  standings: CategoryStandings;
  teams: Team[];
  /** A relay has no games: its tables show the points scored instead. */
  relay?: boolean;
}) {
  const names = teamNames(teams);
  if (standings.tables.length === 0)
    return (
      <EmptyState
        title="Belum ada klasemen"
        description="Klasemen muncul setelah pertandingan grup dipublikasikan."
      />
    );
  return (
    <div className="space-y-5">
      {standings.tables.map((table, index) => (
        <Card
          key={table.groupId}
          style={{ animationDelay: `${Math.min(index, 5) * 70}ms` }}
          className="min-w-0 overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5 motion-safe:animate-fade-up"
        >
          <CardHeader className="border-b border-brand-100/60 bg-gradient-to-r from-brand-50 to-white p-5 sm:p-7">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3 sm:gap-4">
                <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-brand-800 text-white shadow-md shadow-brand-900/15">
                  <Medal aria-hidden="true" className="size-5" />
                </span>
                <div className="min-w-0">
                  <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.18em] text-brand-700">
                    Klasemen grup
                  </p>
                  <CardTitle className="break-words text-xl sm:text-2xl">
                    {table.groupName}
                  </CardTitle>
                </div>
              </div>
              <Badge
                variant="secondary"
                className={
                  table.isComplete
                    ? "bg-brand-100 text-brand-800"
                    : "bg-white text-slate-600 ring-1 ring-slate-200"
                }
              >
                {table.isComplete ? "Selesai" : "Berjalan"}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4 p-3 sm:p-7">
            <div className="overflow-x-auto rounded-2xl border border-slate-100">
              {/* The status sits under the team name and phones drop the game column, so the table fits without sideways scrolling. */}
              <table className="w-full table-fixed text-xs sm:text-sm">
                <caption className="sr-only">
                  Klasemen {table.groupName}
                </caption>
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50 text-left text-[10px] font-bold uppercase tracking-wide text-slate-500 sm:text-xs">
                    <th
                      scope="col"
                      className="w-9 px-1 py-3 text-center sm:w-14"
                      aria-label="Peringkat"
                    >
                      #
                    </th>
                    <th scope="col" className="px-2 py-3">
                      Peserta
                    </th>
                    <th
                      scope="col"
                      className="w-7 px-1 py-3 text-center sm:w-12"
                      title="Main"
                    >
                      M
                    </th>
                    <th
                      scope="col"
                      className="w-7 px-1 py-3 text-center sm:w-12"
                      title="Menang"
                    >
                      Mn
                    </th>
                    <th
                      scope="col"
                      className="w-7 px-1 py-3 text-center sm:w-12"
                      title="Kalah"
                    >
                      K
                    </th>
                    <th
                      scope="col"
                      className="hidden w-16 p-2 text-center sm:table-cell"
                    >
                      {relay ? "Angka" : "Gim"}
                    </th>
                    <th
                      scope="col"
                      className="w-10 bg-brand-50 px-1 py-3 text-center text-brand-800 sm:w-16"
                    >
                      Poin
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map((row) => {
                    const status = (
                      <Badge
                        className="max-w-full whitespace-normal text-left text-[10px] leading-snug"
                        variant={
                          row.qualificationStatus === "QUALIFIED"
                            ? "default"
                            : row.qualificationStatus === "TIE_UNRESOLVED"
                              ? "destructive"
                              : "secondary"
                        }
                      >
                        {qualificationStatusLabel[row.qualificationStatus]}
                      </Badge>
                    );
                    return (
                      <tr
                        key={row.teamId}
                        className={`border-b border-slate-100 transition-colors last:border-0 motion-reduce:transition-none ${row.qualificationStatus === "QUALIFIED" ? "bg-brand-50/40 hover:bg-brand-50/70" : "hover:bg-slate-50/80"}`}
                      >
                        <td className="px-1 py-4 text-center">
                          <span
                            className={`inline-grid size-7 place-items-center rounded-lg font-bold tabular-nums sm:size-9 ${row.qualificationStatus === "QUALIFIED" ? "bg-brand-800 text-white shadow-sm" : "bg-slate-100 text-slate-600"}`}
                          >
                            {row.rank}
                          </span>
                        </td>
                        <th
                          scope="row"
                          className="break-words px-2 py-4 text-left font-semibold text-slate-900"
                        >
                          {names.get(row.teamId) ?? "Tim tidak tersedia"}
                          <div className="mt-2">{status}</div>
                          <p className="mt-2 text-[10px] font-normal text-slate-500 sm:hidden">
                            {relay ? `Angka ${row.pointsFor}–${row.pointsAgainst}` : `Gim ${row.setsWon}–${row.setsLost}`}
                          </p>
                        </th>
                        <td className="px-1 py-4 text-center tabular-nums text-slate-500">
                          {row.played}
                        </td>
                        <td className="px-1 py-4 text-center font-semibold tabular-nums text-brand-800">
                          {row.wins}
                        </td>
                        <td className="px-1 py-4 text-center tabular-nums text-slate-500">
                          {row.losses}
                        </td>
                        <td className="hidden p-2 text-center tabular-nums text-slate-600 sm:table-cell">
                          {relay ? `${row.pointsFor}–${row.pointsAgainst}` : `${row.setsWon}–${row.setsLost}`}
                        </td>
                        <td className="bg-brand-50/60 px-1 py-4 text-center text-lg font-black tabular-nums text-brand-800 sm:text-xl">
                          {row.matchPoints}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="px-1 text-xs leading-relaxed text-slate-500">
              M: main · Mn: menang · K: kalah · {relay ? "Angka: dicetak–kemasukan" : "Gim: menang–kalah"}. Penanda hijau
              menunjukkan peserta yang sudah lolos.
            </p>
            {table.unresolvedTies.map((tie) => (
              <div
                key={tie.tieGroupId}
                role="alert"
                className="break-words rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-relaxed text-amber-900 sm:p-5"
              >
                <strong>Hasil seri di peringkat {tie.rank}.</strong>{" "}
                {tie.teamIds.map((id) => names.get(id) ?? id).join(", ")}
                {tie.blocksQualification
                  ? " — menunggu keputusan panitia."
                  : ""}
              </div>
            ))}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

/**
 * The club (PB) shown for a side: the community that registered the team. Only a team
 * registered without one falls back to its players' own clubs.
 */
function sideClub(
  team: Pick<Team, "clubName">,
  players: { player: { club?: string | null } }[],
): string | null {
  if (team.clubName) return team.clubName;
  const own = [...new Set(players.flatMap(({ player }) => (player.club ? [player.club] : [])))];
  return own.length > 0 ? own.join(" / ") : null;
}

export function PublicMatches({
  matches,
  teams,
  courts,
  slug,
  compact = false,
  mode = "all",
  timezone = "UTC",
  categories = [],
}: {
  matches: MatchSummary[];
  teams: Team[];
  courts: Court[];
  slug: string;
  compact?: boolean;
  mode?: "all" | "upcoming" | "completed";
  timezone?: string;
  categories?: Pick<CategoryDetail, "id" | "name">[];
}) {
  const names = teamNames(teams);
  const courtNames = new Map(courts.map((court) => [court.id, court.name]));
  const categoryNames = new Map(
    categories.map((category) => [category.id, category.name]),
  );
  const memberDetails = (teamId: string | null, lineup?: string[] | null) => {
    const team = teams.find((item) => item.id === teamId);
    const members = lineup ? lineup.flatMap((id) => [...(team?.roster ?? [])].filter(({ player }) => player.id === id)) : team?.members ?? [];
    // The side's club is shown once, under its last player.
    const club = team ? sideClub(team, members) : null;
    return members.map(({ player }, index) => ({
      name: player.displayName || player.fullName,
      club: index === members.length - 1 ? club : null,
    }));
  };
  const searchableTeams = new Map(
    teams.map((team) => [
      team.id,
      [
        team.displayName,
        team.clubName ?? "",
        ...[...team.members, ...(team.roster ?? [])].flatMap(({ player }) => [
          player.fullName,
          player.club ?? "",
          player.displayName ?? "",
        ]),
      ].join(" "),
    ]),
  );
  const visible = matches
    .filter(
      (match) =>
        mode === "all" ||
        (mode === "completed"
          ? match.status === "COMPLETED"
          : match.status !== "COMPLETED" && match.status !== "CANCELLED"),
    )
    .map((match, index) => ({ match, index }))
    .sort((a, b) => compareSchedule(a.match, b.match, timezone) || a.index - b.index)
    .map(({ match }) => match);
  if (visible.length === 0)
    return (
      <EmptyState
        title={
          mode === "completed" ? "Belum ada hasil" : "Belum ada pertandingan"
        }
        description={
          mode === "completed"
            ? "Hasil pertandingan yang selesai akan muncul di sini."
            : "Jadwal pertandingan belum dipublikasikan."
        }
      />
    );
  return (
    <section className="space-y-5">
      {!compact ? (
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold tracking-tight text-slate-950">
              {mode === "completed"
                ? "Hasil pertandingan"
                : "Jadwal pertandingan"}
            </h2>
          </div>
        </div>
      ) : null}
      <PublicMatchFilters
        compact={compact}
        courts={courts}
        categories={categories}
        timezone={timezone}
        slug={slug}
        entries={visible.map((match) => ({
          id: match.id,
          courtId: match.courtId,
          homePlayers:
            match.kind === "TIE" ? [] : memberDetails(match.homeTeamId, match.kind === "RUBBER" ? match.homeLineup : null),
          awayPlayers:
            match.kind === "TIE" ? [] : memberDetails(match.awayTeamId, match.kind === "RUBBER" ? match.awayLineup : null),
          ...liveScoreFields(match),
          revision: match.revision,
          categoryId: match.categoryId,
          scheduledAt: match.scheduledAt,
          scheduledDay: match.scheduledDay,
          turn: match.turn,
          home: names.get(match.homeTeamId ?? "") ?? "Belum ditentukan",
          away: names.get(match.awayTeamId ?? "") ?? "Belum ditentukan",
          result:
            match.status === "COMPLETED" ? resultLabel(match, names) : null,
          tieLabel: isTie(match)
            ? `Pertandingan beregu \u00b7 skor partai${match.status === "IN_PROGRESS" ? " (berjalan)" : ""}`
            : null,
          round: match.roundLabel,
          search: [
            categoryNames.get(match.categoryId),
            searchableTeams.get(match.homeTeamId ?? ""),
            searchableTeams.get(match.awayTeamId ?? ""),
          ]
            .filter(Boolean)
            .join(" "),
        }))}
      >
        {/* Only the compact view shows these server-rendered cards; the full view draws its
            list and grid from `entries`. Rendering them anyway sent every card a second
            time in the page payload (about 8 KB per match) for nothing. */}
        {compact && visible.map((match, index) => (
          <div
            key={match.id}
            style={{ animationDelay: `${Math.min(index, 5) * 60}ms` }}
            className={`group flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-white shadow-lg shadow-slate-900/5 transition-shadow duration-300 hover:shadow-xl hover:shadow-brand-900/10 motion-safe:animate-fade-up motion-reduce:transition-none ${match.status === "IN_PROGRESS" ? "border-brand-300 ring-1 ring-brand-100" : "border-slate-200/80"}`}
          >
            <div
              className={`flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3 ${match.status === "IN_PROGRESS" ? "border-brand-100 bg-brand-50" : "border-slate-100 bg-slate-50/80"}`}
            >
              <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-brand-800">
                {match.status === "IN_PROGRESS" ? (
                  <Activity
                    aria-hidden="true"
                    className="size-4 motion-safe:animate-pulse"
                  />
                ) : (
                  <Trophy aria-hidden="true" className="size-4" />
                )}
                {match.roundLabel}
              </p>
              <StatusBadge status={match.status} />
            </div>
            <div
              className={
                compact
                  ? "flex flex-1 flex-col p-4"
                  : "flex flex-1 flex-col p-5 sm:p-6"
              }
            >
              {categoryNames.has(match.categoryId) ? (
                <Link
                  href={`/tournaments/${slug}/category/${match.categoryId}`}
                  className="mb-4 inline-flex w-fit max-w-full items-center gap-2 rounded-lg bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-800 transition-colors hover:bg-brand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  <LayoutGrid
                    aria-hidden="true"
                    className="size-3.5 shrink-0"
                  />
                  <span className="break-words">
                    {categoryNames.get(match.categoryId)}
                  </span>
                </Link>
              ) : null}
              <div className="flex flex-wrap items-start justify-between gap-3 text-sm">
                <div className="flex items-start gap-2.5">
                  <Clock3
                    aria-hidden="true"
                    className="mt-1 size-4 shrink-0 text-brand-700"
                  />
                  {match.scheduledAt &&
                  Number.isFinite(Date.parse(match.scheduledAt)) ? (
                    <time dateTime={match.scheduledAt}>
                      <span className="block text-lg font-bold tabular-nums text-slate-900">
                        {new Date(match.scheduledAt).toLocaleTimeString(
                          "id-ID",
                          {
                            hour: "2-digit",
                            minute: "2-digit",
                            timeZone: timezone,
                          },
                        )}
                      </span>
                      <span className="text-xs text-slate-500">
                        {new Date(match.scheduledAt).toLocaleDateString(
                          "id-ID",
                          {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                            timeZone: timezone,
                          },
                        )}
                      </span>
                    </time>
                  ) : turnLabel(match) ? (
                    <span>
                      <span className="block text-lg font-bold text-slate-900">
                        {turnLabel(match)}
                      </span>
                      <span className="text-xs text-slate-500">
                        {longDay(match.scheduledDay!)}
                      </span>
                    </span>
                  ) : (
                    <span className="text-slate-500">
                      Jam belum dijadwalkan
                    </span>
                  )}
                </div>
                <p className="flex items-center gap-1.5 text-xs text-slate-500">
                  <MapPin aria-hidden="true" className="size-3.5 shrink-0" />
                  {match.courtId
                    ? (courtNames.get(match.courtId) ??
                      "Lapangan sudah ditentukan")
                    : "Lapangan belum ditentukan"}
                </p>
              </div>
              <div className="my-5 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 rounded-2xl bg-slate-50 p-4 text-center">
                <div
                  className={`min-w-0 break-words rounded-xl border p-2 sm:p-3 ${match.status === "COMPLETED" && match.winnerTeamId && match.winnerTeamId === match.homeTeamId ? "border-brand-200 bg-brand-50 text-brand-900 shadow-sm" : "border-transparent"}`}
                >
                  <strong
                    className={
                      match.winnerTeamId === match.homeTeamId &&
                      match.homeTeamId
                        ? "text-brand-800"
                        : "text-slate-800"
                    }
                  >
                    {match.homeTeamId
                      ? (names.get(match.homeTeamId) ?? "Belum ditentukan")
                      : "Belum ditentukan"}
                  </strong>
                  {hasCardScore(match) ? (
                    <p className="mt-2 text-3xl font-black tabular-nums text-brand-800">
                      {scoreOf(match).home}
                    </p>
                  ) : null}
                  {match.status === "COMPLETED" && match.winnerTeamId && match.winnerTeamId === match.homeTeamId ? (
                    <span className="mt-2 inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-brand-800 ring-1 ring-brand-200">
                      <Check aria-hidden="true" className="size-3" /> Pemenang
                    </span>
                  ) : null}
                </div>
                <span className="text-xs font-semibold uppercase text-slate-400">
                  vs
                </span>
                <div
                  className={`min-w-0 break-words rounded-xl border p-2 sm:p-3 ${match.status === "COMPLETED" && match.winnerTeamId && match.winnerTeamId === match.awayTeamId ? "border-brand-200 bg-brand-50 text-brand-900 shadow-sm" : "border-transparent"}`}
                >
                  <strong
                    className={
                      match.winnerTeamId === match.awayTeamId &&
                      match.awayTeamId
                        ? "text-brand-800"
                        : "text-slate-800"
                    }
                  >
                    {match.awayTeamId
                      ? (names.get(match.awayTeamId) ?? "Belum ditentukan")
                      : "Belum ditentukan"}
                  </strong>
                  {hasCardScore(match) ? (
                    <p className="mt-2 text-3xl font-black tabular-nums text-brand-800">
                      {scoreOf(match).away}
                    </p>
                  ) : null}
                  {match.status === "COMPLETED" && match.winnerTeamId && match.winnerTeamId === match.awayTeamId ? (
                    <span className="mt-2 inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-brand-800 ring-1 ring-brand-200">
                      <Check aria-hidden="true" className="size-3" /> Pemenang
                    </span>
                  ) : null}
                </div>
              </div>
              {isTie(match) ? (
                <p className="mt-2 text-center text-xs text-slate-500">
                  Pertandingan beregu · skor partai
                  {match.status === "IN_PROGRESS" ? " (berjalan)" : ""}
                </p>
              ) : null}
              {match.status === "COMPLETED" ? (
                <p className="mb-4 rounded-xl bg-brand-50 px-3 py-2 text-center text-sm font-medium text-brand-800">
                  {resultLabel(match, names)}
                </p>
              ) : null}
              <div className="mt-auto pt-4">
                <Button
                  asChild
                  variant="outline"
                  size="sm"
                  className="min-h-11 w-full justify-between rounded-xl border-brand-200 text-brand-800 hover:bg-brand-700 hover:text-white motion-reduce:transition-none"
                >
                  <Link href={`/tournaments/${slug}/matches/${match.id}`}>
                    Detail pertandingan
                    <ArrowRight
                      aria-hidden="true"
                      className="size-4 motion-safe:transition-transform motion-safe:group-hover:translate-x-1"
                    />
                  </Link>
                </Button>
              </div>
            </div>
          </div>
        ))}
      </PublicMatchFilters>
    </section>
  );
}

export function BracketView({
  view,
  teams,
  slug,
}: {
  view: BracketView | null;
  teams: Team[];
  slug: string;
}) {
  if (view === null)
    return (
      <EmptyState
        title="Bagan belum tersedia"
        description="Bagan sistem gugur belum dipublikasikan."
      />
    );
  const names = teamNames(teams);
  const slotsById = new Map(view.bracket.slots.map((slot) => [slot.id, slot]));
  const sections = [
    "MAIN",
    ...(view.bracket.thirdPlaceMatch ? ["THIRD_PLACE"] : []),
  ] as const;
  return (
    <div className="space-y-6">
      {view.championTeamId ? (
        <Card className="overflow-hidden rounded-3xl border-brand-900 bg-gradient-to-r from-brand-950 to-brand-800 text-white shadow-xl shadow-brand-950/15 motion-safe:animate-fade-up">
          <CardContent className="flex items-center gap-4 p-5 sm:gap-5 sm:p-8">
            <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-white/10 ring-1 ring-white/15">
              <Trophy aria-hidden="true" className="size-7 text-accent-300" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-[0.18em] text-accent-300">
                Juara
              </p>
              <p className="mt-1 break-words text-xl font-black tracking-tight sm:text-3xl">
                {names.get(view.championTeamId) ?? "Tim tidak tersedia"}
              </p>
            </div>
          </CardContent>
        </Card>
      ) : null}
      {sections.map((section) => {
        const rounds = view.bracket.rounds
          .filter((round) => round.section === section)
          .sort((a, b) => a.roundNumber - b.roundNumber);
        if (rounds.length === 0) return null;
        return (
          <section
            key={section}
            className="min-w-0 overflow-hidden rounded-3xl border border-white bg-white shadow-lg shadow-slate-900/5 motion-safe:animate-fade-up"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-gradient-to-r from-brand-50/80 to-white p-5 sm:px-7">
              <h2 className="flex items-center gap-3 text-xl font-bold">
                <span className="grid size-10 place-items-center rounded-xl bg-brand-800 text-white">
                  <Trophy aria-hidden="true" className="size-5" />
                </span>
                {section === "MAIN" ? "Bagan utama" : "Perebutan juara 3"}
              </h2>
              <p className="flex items-center gap-2 text-xs text-slate-500">
                Geser untuk melihat babak berikutnya{" "}
                <ArrowRight aria-hidden="true" className="size-4" />
              </p>
            </div>
            <div
              tabIndex={0}
              role="region"
              aria-label={
                section === "MAIN"
                  ? "Bagan utama, geser horizontal untuk melihat semua babak"
                  : "Bagan perebutan juara 3"
              }
              className="flex snap-x snap-proximity gap-5 overflow-x-auto bg-slate-50/60 p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 sm:gap-8 sm:p-7"
            >
              {rounds.map((round) => (
                <div
                  key={`${section}-${round.roundNumber}`}
                  className="flex w-64 shrink-0 snap-start flex-col sm:w-72"
                >
                  <div className="mb-5 rounded-xl border border-brand-100 bg-white px-4 py-3 shadow-sm">
                    <p className="mb-1 text-[10px] font-bold uppercase tracking-widest text-brand-700">
                      Babak {round.roundNumber}
                    </p>
                    <h3 className="font-bold text-slate-900">{round.name}</h3>
                  </div>
                  <div className="flex flex-1 flex-col justify-around gap-4">
                    {view.bracket.slots
                      .filter(
                        (slot) =>
                          slot.section === section &&
                          slot.roundNumber === round.roundNumber,
                      )
                      .sort((a, b) => a.slotIndex - b.slotIndex)
                      .map((slot) => {
                        const match = view.matches.find(
                          (candidate) => candidate.bracketSlotId === slot.id,
                        );
                        const target = slot.feedsIntoSlotId
                          ? slotsById.get(slot.feedsIntoSlotId)
                          : undefined;
                        return (
                          <Card
                            key={slot.id}
                            className={`overflow-hidden rounded-2xl shadow-sm transition-shadow hover:shadow-md hover:shadow-brand-900/10 motion-reduce:transition-none ${match?.status === "IN_PROGRESS" ? "border-brand-300 ring-1 ring-brand-100" : "border-slate-200"}`}
                          >
                            <CardContent className="p-0">
                              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-3 py-2.5">
                                <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                                  Babak {slot.roundNumber} · Posisi{" "}
                                  {slot.slotIndex}
                                </p>
                                {match ? (
                                  <StatusBadge status={match.status} />
                                ) : slot.seedNumber ? (
                                  <span className="text-[10px] font-semibold text-brand-700">
                                    Unggulan {slot.seedNumber}
                                  </span>
                                ) : null}
                              </div>
                              {!match ? (
                                <p className="break-words px-4 py-5 text-sm font-semibold text-slate-800">
                                  {slot.isBye
                                    ? "Bye"
                                    : slot.teamId
                                      ? (names.get(slot.teamId) ??
                                        "Tim tidak tersedia")
                                      : "Menunggu peserta"}
                                </p>
                              ) : null}
                              {match ? (
                                <div className="text-sm">
                                  {isTie(match) ? (
                                    <p className="px-3 pt-3 text-[10px] font-semibold text-slate-500">
                                      Beregu · skor partai
                                    </p>
                                  ) : null}
                                  {[
                                    {
                                      id: match.homeTeamId,
                                      score: scoreOf(match).home,
                                    },
                                    {
                                      id: match.awayTeamId,
                                      score: scoreOf(match).away,
                                    },
                                  ].map((side, sideIndex) => {
                                    const winner =
                                      match.status === "COMPLETED" &&
                                      side.id !== null &&
                                      side.id === match.winnerTeamId;
                                    return (
                                      <div
                                        key={sideIndex}
                                        className={`grid grid-cols-[minmax(0,1fr)_2.5rem] items-center gap-2 border-b border-slate-100 px-3 py-3 ${winner ? "bg-brand-50 text-brand-900" : "text-slate-700"}`}
                                      >
                                        <p
                                          className={`min-w-0 break-words leading-snug ${winner ? "font-bold" : "font-medium"}`}
                                        >
                                          {side.id
                                            ? (names.get(side.id) ??
                                              "Tim tidak tersedia")
                                            : "Belum ditentukan"}
                                          {winner ? (
                                            <span className="mt-1 flex items-center gap-1 text-[10px] font-semibold text-brand-700">
                                              <Check
                                                aria-hidden="true"
                                                className="size-3"
                                              />
                                              Pemenang
                                            </span>
                                          ) : null}
                                        </p>
                                        <span
                                          aria-label={`${side.id ? (names.get(side.id) ?? "Tim tidak tersedia") : "Belum ditentukan"}: ${showsScore(match) ? `${side.score} ${scoreUnit(match)}` : "skor belum tersedia"}`}
                                          className={`grid min-h-9 place-items-center rounded-lg text-xl font-bold tabular-nums ${winner ? "bg-brand-800 text-white" : "bg-slate-100 text-slate-600"}`}
                                        >
                                          {showsScore(match) ? side.score : "–"}
                                        </span>
                                      </div>
                                    );
                                  })}
                                  {match.resultType === "WALKOVER" ||
                                  match.resultType === "RETIREMENT" ? (
                                    <p className="px-3 pt-2 text-xs font-semibold text-slate-500">
                                      {match.resultType === "WALKOVER"
                                        ? "Walkover"
                                        : "Mundur (retired)"}
                                    </p>
                                  ) : null}
                                  <Link
                                    href={`/tournaments/${slug}/matches/${match.id}`}
                                    className="flex min-h-11 items-center justify-between gap-2 px-3 py-3 text-xs font-semibold text-brand-800 transition-colors hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
                                  >
                                    Lihat pertandingan
                                    <ArrowRight
                                      aria-hidden="true"
                                      className="size-3.5"
                                    />
                                  </Link>
                                </div>
                              ) : null}
                              {target ? (
                                <p className="border-t border-slate-100 bg-slate-50/80 px-3 py-2.5 text-[10px] leading-relaxed text-slate-500">
                                  Maju ke babak {target.roundNumber} · posisi{" "}
                                  {target.slotIndex}
                                </p>
                              ) : !round.hasMatches ? (
                                <p className="border-t border-slate-100 bg-slate-50/80 px-3 py-2.5 text-[10px] text-slate-500">
                                  Posisi akhir
                                </p>
                              ) : null}
                            </CardContent>
                          </Card>
                        );
                      })}
                  </div>
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

export function MatchDetailView({
  match,
  category,
  tournament,
  teams,
  rubbers = [],
  tie = null,
}: {
  match: MatchDetail;
  category: CategoryDetail;
  tournament: TournamentDetail;
  teams: Team[];
  /** A tie's rubbers, with their games. */
  rubbers?: MatchDetail[];
  /** A rubber's tie. */
  tie?: MatchDetail | null;
}) {
  if (match.kind === "TIE")
    return (
      <TieDetailView
        match={match}
        category={category}
        tournament={tournament}
        teams={teams}
        rubbers={rubbers}
      />
    );
  const names = teamNames(teams);
  const home = match.homeTeamId
    ? (names.get(match.homeTeamId) ?? "Belum ditentukan")
    : "Belum ditentukan";
  const away = match.awayTeamId
    ? (names.get(match.awayTeamId) ?? "Belum ditentukan")
    : "Belum ditentukan";
  const court =
    tournament.courts.find((item) => item.id === match.courtId)?.name ??
    "Lapangan belum ditentukan";
  if (match.relay)
    return (
      <div className="min-w-0 space-y-4 motion-safe:animate-fade-up sm:space-y-5">
        <div className="space-y-3">
          <Link
            href={`/tournaments/${tournament.slug}/category/${category.id}/matches`}
            className="inline-flex items-center gap-1.5 rounded-lg text-sm font-semibold text-brand-800 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
            Pertandingan {category.name}
          </Link>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">
                {tournament.name} · {category.name}
              </p>
              <h1 className="mt-1 break-words text-xl font-bold tracking-tight text-slate-950 sm:text-2xl">
                {match.roundLabel}
              </h1>
              <p className="mt-1 text-sm text-slate-500">{court}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <PublicViewerCount tournamentId={tournament.id} />
              <StatusBadge status={match.status} />
            </div>
          </div>
        </div>
        <RelayScoreboard match={match} home={home} away={away} />
      </div>
    );
  const orderedSets = [...match.sets].sort((a, b) => a.setNumber - b.setNumber);
  const activeSet = orderedSets.find((set) => set.status === "IN_PROGRESS");
  const featuredSet =
    match.status === "IN_PROGRESS"
      ? (activeSet ?? orderedSets.at(-1))
      : undefined;
  const historySets = orderedSets.filter(
    (set) => set.setNumber !== featuredSet?.setNumber,
  );
  const playersFor = (teamId: string | null, lineup: string[] | null) => {
    const team = teams.find((item) => item.id === teamId);
    if (lineup !== null) return lineupNames(lineup, team?.roster ?? null) ?? [];
    return [...(team?.members ?? [])]
      .sort((a, b) => a.position - b.position)
      .map(({ player }) => player.displayName || player.fullName);
  };
  const homePlayers = playersFor(match.homeTeamId, match.homeLineup);
  const awayPlayers = playersFor(match.awayTeamId, match.awayLineup);
  /** The club a side plays for: the community that registered it (see `sideClub`). */
  const clubFor = (teamId: string | null, lineup: string[] | null) => {
    const team = teams.find((item) => item.id === teamId);
    if (!team) return null;
    const players =
      lineup !== null
        ? lineup.flatMap((id) =>
            (team.roster ?? []).filter(({ player }) => player.id === id),
          )
        : team.members;
    return sideClub(team, players);
  };
  const homeClub = clubFor(match.homeTeamId, match.homeLineup);
  const awayClub = clubFor(match.awayTeamId, match.awayLineup);
  const service = activeSet?.serviceState;
  const servingPlayers = service?.side === "HOME" ? homePlayers : awayPlayers;
  const servingName = service ? servingPlayers[service.playerIndex] : null;
  const servingTeam = service?.side === "HOME" ? home : away;
  return (
    <div className="min-w-0 space-y-4 motion-safe:animate-fade-up sm:space-y-5">
      <div className="space-y-3">
        <Link
          href={`/tournaments/${tournament.slug}`}
          className="inline-flex items-center gap-1.5 rounded-lg text-sm font-semibold text-brand-800 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          Semua pertandingan
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">
              {tournament.name} · {category.name}
            </p>
            <h1 className="mt-1 break-words text-xl font-bold tracking-tight text-slate-950 sm:text-2xl">
              {match.roundLabel}
            </h1>
            <p className="mt-1 text-sm leading-relaxed text-slate-500">
              {match.scheduledAt
                ? new Date(match.scheduledAt).toLocaleString("id-ID", {
                    dateStyle: "medium",
                    timeStyle: "short",
                    timeZone: resolveTimeZone(tournament.timezone),
                  })
                : scheduleWithoutTime(match)}{" "}
              · {court}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PublicViewerCount tournamentId={tournament.id} />
            <StatusBadge status={match.status} />
          </div>
        </div>
      </div>
      {match.kind === "RUBBER" && tie ? (
        <RubberBanner
          match={match}
          tie={tie}
          tournament={tournament}
          teams={teams}
        />
      ) : null}
      {featuredSet ? (
        <LiveMatchScoreCard
          set={featuredSet}
          active={!!activeSet}
          home={home}
          away={away}
          homePlayers={homePlayers}
          awayPlayers={awayPlayers}
          homeClub={homeClub}
          awayClub={awayClub}
          homeSetsWon={match.homeSetsWon}
          awaySetsWon={match.awaySetsWon}
          service={service}
          servingName={servingName ?? servingTeam}
          startedAt={match.startedAt}
          completedAt={match.completedAt}
        />
      ) : (
        <Card className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5">
          <p className="bg-gradient-to-r from-brand-950 to-brand-800 px-6 py-4 text-center text-xs font-semibold uppercase tracking-widest text-brand-100">
            Gim dimenangkan
          </p>
          <CardContent className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 px-4 py-8 text-center sm:p-10">
            <div>
              <p className="break-words text-sm font-bold text-slate-800 sm:text-lg">
                {home}
              </p>
              {homeClub ? (
                <p className="mt-0.5 break-words text-xs text-slate-500">
                  {homeClub}
                </p>
              ) : null}
              <p className="mt-4 text-5xl font-black tabular-nums text-brand-800 sm:text-7xl">
                {match.resultType === "WALKOVER" || match.scoreHidden ? "—" : match.homeSetsWon}
              </p>
            </div>
            <span className="text-slate-400">vs</span>
            <div>
              <p className="break-words text-sm font-bold text-slate-800 sm:text-lg">
                {away}
              </p>
              {awayClub ? (
                <p className="mt-0.5 break-words text-xs text-slate-500">
                  {awayClub}
                </p>
              ) : null}
              <p className="mt-4 text-5xl font-black tabular-nums text-brand-800 sm:text-7xl">
                {match.resultType === "WALKOVER" || match.scoreHidden ? "—" : match.awaySetsWon}
              </p>
            </div>
          </CardContent>
        </Card>
      )}
      {historySets.length > 0 || match.status === "COMPLETED" ? (
        <Card className="overflow-hidden rounded-3xl border-white shadow-lg shadow-slate-900/5">
          <CardHeader className="border-b border-slate-100 bg-gradient-to-r from-brand-50/70 to-white sm:px-8">
            <CardTitle className="flex flex-wrap items-center justify-between gap-2">
              {match.status === "COMPLETED" ? "Hasil" : "Riwayat gim"}
              {/* How long it took, from start to result, as on a BWF results sheet. */}
              {match.status === "COMPLETED" ? (
                <MatchClock startedAt={match.startedAt} endedAt={match.completedAt} className="text-sm font-semibold text-slate-600" />
              ) : null}
            </CardTitle>
            <CardDescription>
              {match.status === "COMPLETED"
                ? resultLabel(match, names)
                : match.status === "CANCELLED"
                  ? "Skor yang tercatat sebelum pertandingan dibatalkan."
                  : "Skor gim yang sudah dimainkan."}
            </CardDescription>
          </CardHeader>
          <CardContent className="p-5 sm:p-8">
            {historySets.length === 0 ? (
              <p className="text-sm text-slate-500">
                Tidak ada skor reli yang dicatat untuk hasil ini.
              </p>
            ) : (
              <div
                className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
                aria-live="polite"
                aria-atomic="true"
              >
                {historySets.map((set) => (
                  <div
                    key={set.setNumber}
                    className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-3 rounded-2xl border border-slate-100 bg-slate-50/80 p-4"
                  >
                    <span>Gim {set.setNumber}</span>
                    <strong
                      className="text-2xl font-bold tabular-nums text-brand-800"
                      aria-label={`${home}: ${set.homeScore} poin`}
                    >
                      {set.homeScore}
                    </strong>
                    <span>–</span>
                    <strong
                      className="text-2xl font-bold tabular-nums text-brand-800"
                      aria-label={`${away}: ${set.awayScore} poin`}
                    >
                      {set.awayScore}
                    </strong>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      ) : !featuredSet ? (
        <EmptyState
          title={
            match.status === "CANCELLED"
              ? "Pertandingan dibatalkan"
              : "Menunggu gim dimulai"
          }
          description={
            match.status === "CANCELLED"
              ? "Belum ada skor gim yang dicatat."
              : "Skor akan muncul dan diperbarui otomatis saat wasit memulai gim dan mencatat poin."
          }
        />
      ) : null}
    </div>
  );
}

function LiveMatchScoreCard({
  set,
  active,
  home,
  away,
  homePlayers,
  awayPlayers,
  homeClub,
  awayClub,
  homeSetsWon,
  awaySetsWon,
  service,
  servingName,
  startedAt,
  completedAt,
}: {
  set: MatchSet;
  active: boolean;
  home: string;
  away: string;
  homePlayers: string[];
  awayPlayers: string[];
  homeClub: string | null;
  awayClub: string | null;
  homeSetsWon: number;
  awaySetsWon: number;
  service: ServiceState | null | undefined;
  servingName: string;
  startedAt: string | null;
  completedAt: string | null;
}) {
  const sides = [
    { side: "HOME", label: home, club: homeClub, players: homePlayers, setsWon: homeSetsWon, points: set.homeScore },
    { side: "AWAY", label: away, club: awayClub, players: awayPlayers, setsWon: awaySetsWon, points: set.awayScore },
  ] as const;
  return (
    <Card className="overflow-hidden rounded-3xl border-brand-200 bg-white shadow-xl shadow-brand-950/10">
      <CardContent className="p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-brand-100 bg-brand-50/70 px-4 py-3 sm:px-7">
          <div className="flex items-center gap-2.5">
            <span className="font-bold text-brand-950">Gim {set.setNumber}</span>
            <MatchClock startedAt={startedAt} endedAt={completedAt} className="text-sm text-brand-900" />
            {active ? (
              <Badge className="gap-1.5 bg-brand-700 text-white">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-white motion-safe:animate-pulse" />
                Live
              </Badge>
            ) : (
              <span className="text-xs font-medium text-slate-600">Menunggu gim berikutnya</span>
            )}
          </div>
          {active ? (
            <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-brand-800 sm:text-sm">
              <Shuttlecock className="size-4 shrink-0" />
              <span className="min-w-0 break-words">{service ? `Servis: ${servingName}` : "Servis belum ditentukan"}</span>
            </span>
          ) : null}
        </div>
        <div className="divide-y divide-slate-100 px-4 sm:px-7" role="status" aria-label={`Poin gim ${set.setNumber}`} aria-atomic="true">
          {sides.map((entry) => (
            <div key={entry.side} className="grid min-h-28 grid-cols-[minmax(0,1fr)_3rem_4.5rem] items-center gap-2 py-4 sm:min-h-36 sm:grid-cols-[minmax(0,1fr)_4rem_7rem] sm:gap-4 sm:py-5">
              <div className="min-w-0">
                <p className="mb-1 text-[10px] font-semibold uppercase tracking-widest text-slate-500 sm:text-xs">{entry.side === "HOME" ? "Kandang" : "Tamu"}</p>
                <div className="space-y-0.5">
                  {(entry.players.length ? entry.players : [entry.label]).map((player, index) => (
                    <p key={`${entry.side}-${index}`} className="flex min-w-0 items-center gap-1.5 break-words text-sm font-bold leading-snug text-slate-900 sm:text-lg">
                      {player}
                      {active && entry.players.length > 0 && service?.side === entry.side && service.playerIndex === index ? (
                        <span aria-label={`${player} sedang servis`} className="inline-flex shrink-0 text-brand-700">
                          <Shuttlecock className="size-4 sm:size-5" />
                        </span>
                      ) : null}
                    </p>
                  ))}
                </div>
                {entry.players.length > 0 && entry.label !== entry.players.join(" / ") ? (
                  <p className="mt-1 truncate text-xs text-slate-500">{entry.label}</p>
                ) : null}
                {entry.club ? (
                  <p className="mt-0.5 break-words text-xs font-semibold text-brand-800">{entry.club}</p>
                ) : null}
              </div>
              <div className="text-center">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Gim</p>
                <p className="mt-1 text-xl font-bold tabular-nums text-slate-600 sm:text-2xl">{entry.setsWon}</p>
              </div>
              <div className="text-right">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Poin</p>
                <p className={`mt-1 text-5xl font-black leading-none tracking-tight tabular-nums sm:text-7xl ${entry.points > (entry.side === "HOME" ? set.awayScore : set.homeScore) ? "text-brand-700" : "text-slate-900"}`}>
                  <span className="sr-only">{entry.label}: </span>{entry.points}
                </p>
              </div>
            </div>
          ))}
        </div>
        <p className="border-t border-slate-100 bg-slate-50/70 px-4 py-2.5 text-center text-xs text-slate-500">
          {active ? "Berlangsung" : "Gim selesai"}
        </p>
      </CardContent>
    </Card>
  );
}

function rosterOf(teams: Team[], teamId: string | null) {
  return teams.find((team) => team.id === teamId)?.roster ?? null;
}

/** "A / B" for a lineup, or null while the organiser has not set it. */
function lineupLine(
  ids: string[] | null,
  teams: Team[],
  teamId: string | null,
) {
  return lineupNames(ids, rosterOf(teams, teamId))?.join(" / ") ?? null;
}

function RubberStatusBadge({
  rubber,
  tie,
}: {
  rubber: Pick<MatchSummary, "status">;
  tie: Pick<MatchSummary, "status" | "resultType">;
}) {
  const status = rubberStatus(rubber, tie);
  return (
    <Badge
      variant={
        status.tone === "dead"
          ? "destructive"
          : status.tone === "pending"
            ? "secondary"
            : "default"
      }
    >
      {status.label}
    </Badge>
  );
}

/** Above a rubber's own scoring: which partai, how its tie stands, who is on court. */
function RubberBanner({
  match,
  tie,
  tournament,
  teams,
}: {
  match: MatchDetail;
  tie: MatchDetail;
  tournament: TournamentDetail;
  teams: Team[];
}) {
  const names = teamNames(teams);
  const home = lineupLine(match.homeLineup, teams, match.homeTeamId);
  const away = lineupLine(match.awayLineup, teams, match.awayTeamId);
  const status = rubberStatus(match, tie);
  return (
    <Card className="border-brand-200">
      <CardContent className="space-y-2 p-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-semibold">{rubberTitle(match)}</p>
          <RubberStatusBadge rubber={match} tie={tie} />
        </div>
        <Link
          href={`/tournaments/${tournament.slug}/matches/${tie.id}`}
          className="block font-semibold text-brand-800 hover:underline"
        >
          Pertandingan beregu: {names.get(tie.homeTeamId ?? "") ?? "Kandang"}{" "}
          {tie.homeRubbersWon}–{tie.awayRubbersWon}{" "}
          {names.get(tie.awayTeamId ?? "") ?? "Tamu"}
        </Link>
        {home && away ? (
          <p className="text-slate-700">
            {home} <span className="text-slate-400">vs</span> {away}
          </p>
        ) : null}
        {status.hint ? <p className="text-slate-500">{status.hint}</p> : null}
      </CardContent>
    </Card>
  );
}

/**
 * A TEAM NORMAL tie: its score is partai (rubbers) won — a tie has no games of its own,
 * so no game score is ever shown for it — followed by each rubber and who played it.
 */
function TieDetailView({
  match,
  category,
  tournament,
  teams,
  rubbers,
}: {
  match: MatchDetail;
  category: CategoryDetail;
  tournament: TournamentDetail;
  teams: Team[];
  rubbers: MatchDetail[];
}) {
  const names = teamNames(teams);
  const home = names.get(match.homeTeamId ?? "") ?? "Belum ditentukan";
  const away = names.get(match.awayTeamId ?? "") ?? "Belum ditentukan";
  const court =
    tournament.courts.find((item) => item.id === match.courtId)?.name ??
    "Lapangan belum ditentukan";
  const ordered = inPlayOrder(rubbers);
  const toWin = Math.floor(ordered.length / 2) + 1;
  const walkover = match.resultType === "WALKOVER";
  const noScore = walkover || !!match.scoreHidden;
  return (
    <div className="space-y-5">
      <div>
        <Link
          href={`/tournaments/${tournament.slug}/category/${category.id}/matches`}
          className="text-sm font-semibold text-brand-800 hover:underline"
        >
          ← Pertandingan {category.name}
        </Link>
        <div className="mt-3 flex items-start justify-between gap-3">
          <div>
            <p className="text-sm text-slate-500">
              {tournament.name} · {category.name} · Pertandingan beregu
            </p>
            <h1 className="text-3xl font-black">{match.roundLabel}</h1>
            <p className="mt-1 text-slate-600">
              {match.scheduledAt
                ? new Date(match.scheduledAt).toLocaleString("id-ID")
                : scheduleWithoutTime(match)}{" "}
              · {court}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PublicViewerCount tournamentId={tournament.id} />
            <StatusBadge status={match.status} />
          </div>
        </div>
      </div>
      <Card>
        <p className="px-6 pt-5 text-center text-xs font-semibold uppercase tracking-wide text-slate-500">
          Skor partai
        </p>
        <CardContent
          className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 p-6 text-center"
          role="status"
          aria-label={match.scoreHidden ? "Skor partai disembunyikan sementara" : `Skor partai: ${home} ${match.homeRubbersWon}, ${away} ${match.awayRubbersWon}`}
        >
          <div>
            <p className="font-bold">{home}</p>
            <p className="mt-2 text-5xl font-black tabular-nums">
              {noScore ? "—" : match.homeRubbersWon}
            </p>
          </div>
          <span className="text-slate-400">vs</span>
          <div>
            <p className="font-bold">{away}</p>
            <p className="mt-2 text-5xl font-black tabular-nums">
              {noScore ? "—" : match.awayRubbersWon}
            </p>
          </div>
        </CardContent>
        <p className="px-6 pb-5 text-center text-sm text-slate-600">
          {match.status === "COMPLETED"
            ? resultLabel(match, names)
            : match.status === "CANCELLED"
              ? "Pertandingan beregu dibatalkan."
              : `Tim yang lebih dulu menang ${toWin} partai memenangkan pertandingan.`}
        </p>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Partai</CardTitle>
          <CardDescription>
            {ordered.length === 0
              ? "Daftar partai belum tersedia."
              : "Hasil tiap partai dan pemain yang turun."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3" aria-live="polite">
          {ordered.map((rubber) => {
            const status = rubberStatus(rubber, match);
            const homeLine = lineupLine(
              rubber.homeLineup,
              teams,
              rubber.homeTeamId,
            );
            const awayLine = lineupLine(
              rubber.awayLineup,
              teams,
              rubber.awayTeamId,
            );
            const liveSet = rubber.sets.find(
              (set) => set.status === "IN_PROGRESS",
            );
            const played =
              !rubber.scoreHidden && (rubber.status === "COMPLETED" || rubber.status === "IN_PROGRESS");
            return (
              <div
                key={rubber.id}
                className={`rounded-xl border p-4 ${status.tone === "dead" ? "border-rose-100 bg-rose-50/40" : status.tone === "live" ? "border-brand-300 bg-brand-50/40" : "border-slate-200"}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">{rubberTitle(rubber)}</p>
                  <RubberStatusBadge rubber={rubber} tie={match} />
                </div>
                <p className="mt-2 text-sm text-slate-700">
                  {homeLine && awayLine ? (
                    <>
                      {homeLine} <span className="text-slate-400">vs</span>{" "}
                      {awayLine}
                    </>
                  ) : (
                    "Susunan pemain belum diumumkan."
                  )}
                </p>
                {played ? (
                  <p className="mt-2 text-sm">
                    <strong className="font-mono text-base tabular-nums">
                      {rubber.homeSetsWon}–{rubber.awaySetsWon}
                    </strong>{" "}
                    <span className="text-slate-500">gim</span>
                    {liveSet ? (
                      <span className="text-slate-600">
                        {" "}
                        · Gim {liveSet.setNumber}: {liveSet.homeScore}–
                        {liveSet.awayScore}
                      </span>
                    ) : null}
                    {rubber.status === "COMPLETED" && rubber.winnerTeamId ? (
                      <span className="text-slate-600">
                        {" "}
                        · Pemenang:{" "}
                        {names.get(rubber.winnerTeamId) ?? "Tim tidak tersedia"}
                      </span>
                    ) : null}
                  </p>
                ) : null}
                {status.hint ? (
                  <p className="mt-2 text-xs text-slate-500">{status.hint}</p>
                ) : null}
                <Link
                  href={`/tournaments/${tournament.slug}/matches/${rubber.id}`}
                  className="mt-3 inline-block text-sm font-semibold text-brand-800 hover:underline"
                >
                  Detail partai
                </Link>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}

function resultLabel(
  match: MatchSummary | MatchDetail,
  names: Map<string, string>,
) {
  const walkoverAgainst =
    "walkoverAgainstTeamId" in match ? match.walkoverAgainstTeamId : null;
  const retired = "retiredTeamId" in match ? match.retiredTeamId : null;
  const winner = match.winnerTeamId
    ? (names.get(match.winnerTeamId) ?? "Tim tidak tersedia")
    : "Belum ditentukan";
  if (match.resultType === "WALKOVER")
    return `Walkover. Pemenang: ${winner}${walkoverAgainst ? `; ${names.get(walkoverAgainst) ?? "tim lawan"} tidak hadir` : ""}.`;
  if (match.resultType === "RETIREMENT")
    return `Mundur (retired). Pemenang: ${winner}${retired ? `; ${names.get(retired) ?? "tim lawan"} mundur` : ""}.`;
  return match.winnerTeamId ? `Pemenang: ${winner}.` : "Hasil sudah dicatat.";
}

function StatusBadge({ status }: { status: string }) {
  return (
    <Badge
      variant={
        status === "CANCELLED"
          ? "destructive"
          : status === "COMPLETED" || status === "IN_PROGRESS"
            ? "default"
            : "secondary"
      }
    >
      {STATUS_LABEL[status] ?? status.replaceAll("_", " ")}
    </Badge>
  );
}
function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        {label}
      </p>
      <p className="mt-1 font-medium">{value}</p>
    </div>
  );
}
function teamNames(teams: Team[]) {
  return new Map(teams.map((team) => [team.id, team.displayName]));
}
