import type {
  BracketView,
  CategoryDetail,
  CategoryStandings,
  Court,
  Group,
  MatchDetail,
  MatchSummary,
  Stage,
  Team,
  TournamentDetail,
  TournamentSummary,
} from "@tournament/contracts";
import {
  Activity,
  ArrowRight,
  CalendarDays,
  ClipboardList,
  MapPin,
  Medal,
  Trophy,
  Users,
} from "lucide-react";
import Link from "next/link";

import { PageHeading } from "@/components/page-heading";
import { CourtLines, Shuttlecock } from "@/components/public/court-art";
import { Badge } from "@/components/ui/badge";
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
  disciplineLabel,
  matchStatusLabel,
  qualificationStatusLabel,
  stageStatusLabel,
  tournamentStatusLabel,
} from "@/lib/labels";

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

const HERO_TAGS = ["Jadwal", "Klasemen", "Bagan", "Hasil langsung"];

export function TournamentsHero({
  tournaments,
}: {
  tournaments: TournamentSummary[];
}) {
  const count = (status: TournamentSummary["status"]) =>
    tournaments.filter((tournament) => tournament.status === status).length;
  const stats = [
    {
      label: "Total turnamen",
      value: tournaments.length,
      icon: Trophy,
    },
    {
      label: "Sedang berlangsung",
      value: count("IN_PROGRESS"),
      icon: Activity,
    },
    {
      label: "Pendaftaran dibuka",
      value: count("REGISTRATION_OPEN"),
      icon: ClipboardList,
    },
    {
      label: "Sudah selesai",
      value: count("COMPLETED"),
      icon: Medal,
    },
  ];
  return (
    <section className="mb-12 space-y-4">
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-slate-950 via-brand-950 to-brand-900 text-white shadow-xl shadow-brand-950/20">
        <div className="pointer-events-none absolute -top-32 -left-24 size-80 rounded-full bg-brand-500/20 blur-3xl" />
        <div className="relative grid items-center gap-10 p-6 sm:p-10 lg:grid-cols-[1.1fr_0.9fr]">
          <div>
            <span className=  "inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-semibold text-brand-200 backdrop-blur">
              <span className="size-1.5 animate-pulse rounded-full bg-accent-400" />
              Pusat informasi turnamen
            </span>
            <h1 className="mt-5 text-4xl font-black leading-[1.05] tracking-tight sm:text-5xl">
              Ikuti setiap reli,
              <br />
              <span className="bg-gradient-to-r from-brand-300 to-accent-300 bg-clip-text text-transparent">
                dari undian sampai juara.
              </span>
            </h1>
            <p className="mt-4 max-w-md text-sm leading-6 text-slate-300 sm:text-base">
              Lihat jadwal, peserta, klasemen, bagan, dan hasil pertandingan
              bulu tangkis tanpa perlu masuk.
            </p>
            <div className="mt-6 flex flex-wrap gap-2">
              {HERO_TAGS.map((tag) => (
                <span
                  key={tag}
                  className="rounded-full bg-white/10 px-3 py-1 text-xs font-medium text-slate-200"
                >
                  {tag}
                </span>
              ))}
            </div>
            <a
              href="#daftar-turnamen"
              className="mt-8 inline-flex items-center gap-2 rounded-full bg-accent-400 px-5 py-3 text-sm font-bold text-slate-950 transition-colors hover:bg-accent-300"
            >
              Jelajahi turnamen
              <ArrowRight className="size-4" />
            </a>
          </div>
          <HeroCourt />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"
          >
            <div>
              <p className="text-xs font-medium text-slate-500 sm:text-sm">
                {stat.label}
              </p>
              <p className="mt-1 text-2xl font-black tracking-tight sm:text-3xl">
                {stat.value}
              </p>
            </div>
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700">
              <stat.icon className="size-5" />
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** The hero's illustration: a tilted court with players, a shuttle and a live score card. */
function HeroCourt() {
  return (
    <div className="relative mx-auto w-full max-w-md lg:max-w-none" aria-hidden="true">
      <div className="rounded-3xl border border-white/10 bg-white/5 p-4 backdrop-blur-sm sm:p-6">
        <div className="relative rounded-2xl bg-gradient-to-br from-brand-600 to-brand-800 p-3 shadow-inner [transform:perspective(900px)_rotateX(18deg)]">
          <CourtLines className="w-full text-white/80" />
          {[
            "left-[18%] top-[30%]",
            "left-[30%] top-[68%]",
            "left-[66%] top-[24%]",
            "left-[80%] top-[62%]",
          ].map((position, index) => (
            <span
              key={position}
              className={`absolute ${position} size-3 rounded-full ring-4 ${index < 2 ? "bg-accent-300 ring-accent-300/30" : "bg-white ring-white/30"}`}
            />
          ))}
        </div>
        <div className="mt-4 flex justify-between text-[10px] font-medium uppercase tracking-widest text-white/40">
          <span>13,4 m</span>
          <span>Net 1,55 m</span>
          <span>6,1 m</span>
        </div>
      </div>
      <Shuttlecock className="absolute -top-6 right-6 size-16 text-white drop-shadow-lg sm:size-20" />
      <div className="absolute -top-5 left-4 rounded-2xl bg-white p-3 text-slate-950 shadow-xl sm:left-8">
        <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-red-600">
          <span className="size-1.5 animate-pulse rounded-full bg-red-600" />
          Live
        </p>
        <p className="mt-1 text-sm font-black tabular-nums">
          21 – 19 · <span className="text-brand-700">Gim 2</span>
        </p>
      </div>
    </div>
  );
}

const STATUS_DOT: Partial<Record<TournamentSummary["status"], string>> = {
  IN_PROGRESS: "bg-brand-400 animate-pulse",
  REGISTRATION_OPEN: "bg-accent-400",
  COMPLETED: "bg-slate-300",
  CANCELLED: "bg-red-400",
};

const BANNER_GRADIENTS = [
  "from-brand-600 to-brand-900",
  "from-brand-800 to-slate-950",
  "from-brand-500 to-brand-800",
];

export function TournamentList({
  tournaments,
}: {
  tournaments: TournamentSummary[];
}) {
  return (
    <section id="daftar-turnamen" className="scroll-mt-24">
      <div className="mb-5 flex items-end justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-700">
            Publik
          </p>
          <h2 className="mt-1 text-2xl font-bold tracking-tight text-slate-950">
            Daftar turnamen
          </h2>
        </div>
        <span className="rounded-full bg-white px-3 py-1 text-sm font-semibold text-slate-600 shadow-sm ring-1 ring-slate-200">
          {tournaments.length} turnamen
        </span>
      </div>
      {tournaments.length === 0 ? (
        <EmptyState
          title="Belum ada turnamen"
          description="Turnamen akan tampil di sini setelah dipublikasikan oleh panitia."
        />
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {tournaments.map((tournament, index) => (
            <TournamentCard
              key={tournament.id}
              tournament={tournament}
              gradient={BANNER_GRADIENTS[index % BANNER_GRADIENTS.length]}
            />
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
      className="group flex flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm transition-all duration-300 hover:-translate-y-1 hover:shadow-xl hover:shadow-brand-900/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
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
    </Link>
  );
}

export function TournamentHero({
  tournament,
}: {
  tournament: TournamentDetail;
}) {
  return (
    <PageHeading
      eyebrow="Turnamen"
      title={tournament.name}
      description={
        tournament.description ??
        `${dateRange(tournament.startDate, tournament.endDate)}${tournament.venue ? ` di ${tournament.venue}` : ""}.`
      }
      action={<StatusBadge status={tournament.status} />}
    />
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
    { key: "overview", label: "Ringkasan", href: `/tournaments/${slug}` },
    {
      key: "categories",
      label: "Kategori",
      href: `/tournaments/${slug}/categories`,
    },
    {
      key: "matches",
      label: "Pertandingan",
      href: `/tournaments/${slug}/matches`,
    },
    { key: "results", label: "Hasil", href: `/tournaments/${slug}/results` },
  ];
  return (
    <nav
      aria-label="Bagian turnamen"
      className="scrollbar-none mb-6 flex gap-2 overflow-x-auto border-b border-stone-200 pb-3"
    >
      {links.map((item) => (
        <Link
          key={item.key}
          href={item.href}
          className={`whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium ${active === item.key ? "bg-brand-700 text-white" : "text-slate-600 hover:bg-white"}`}
        >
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
  return (
    <div className="grid gap-4 lg:grid-cols-[1.2fr_0.8fr]">
      <Card>
        <CardHeader>
          <CardTitle>Informasi turnamen</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Info
            label="Tanggal"
            value={dateRange(tournament.startDate, tournament.endDate)}
          />
          <Info label="Tempat" value={tournament.venue ?? "Akan diumumkan"} />
          <Info
            label="Penyelenggara"
            value={tournament.organizerName ?? "Tidak dicantumkan"}
          />
          <Info label="Zona waktu" value={tournament.timezone} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Kompetisi</CardTitle>
          <CardDescription>
            Kategori dan lapangan yang dipublikasikan.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-3">
          <Info label="Kategori" value={String(categories.length)} />
          <Info label="Lapangan" value={String(tournament.courts.length)} />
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
    <div className="grid gap-4 md:grid-cols-2">
      {categories.map((category) => (
        <Card key={category.id}>
          <CardHeader>
            <div className="flex justify-between gap-3">
              <div>
                <CardTitle>{category.name}</CardTitle>
                <CardDescription>
                  {disciplineLabel[category.discipline]} ·{" "}
                  {formatText(category)}
                </CardDescription>
              </div>
              <StatusBadge status={category.status} />
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-slate-600">
              {category.formatSummary.scoring}
            </p>
            <p className="flex items-center gap-2 text-sm text-slate-600">
              <Users className="size-4" />
              {category.confirmedTeams} tim terkonfirmasi
            </p>
            <Button asChild variant="outline" className="w-full">
              <Link href={`/tournaments/${slug}/category/${category.id}`}>
                Buka kategori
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
  const sections = ["overview", "groups", "standings", "matches", "bracket"];
  return (
    <>
      <div className="mb-5">
        <Link
          href={`/tournaments/${tournament.slug}/categories`}
          className="text-sm font-semibold text-brand-800 hover:underline"
        >
          ← {tournament.name}
        </Link>
        <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm font-semibold uppercase tracking-wide text-brand-700">
              {category.code}
            </p>
            <h1 className="text-3xl font-black tracking-tight">
              {category.name}
            </h1>
            <p className="mt-1 text-slate-600">
              {disciplineLabel[category.discipline]} · {formatText(category)}
            </p>
          </div>
          <StatusBadge status={category.status} />
        </div>
      </div>
      <nav
        aria-label="Bagian kategori"
        className="scrollbar-none mb-6 flex gap-2 overflow-x-auto border-b border-stone-200 pb-3"
      >
        {sections.map((section) => (
          <Link
            key={section}
            href={section === "overview" ? root : `${root}/${section}`}
            className={`whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium ${active === section ? "bg-brand-700 text-white" : "text-slate-600 hover:bg-white"}`}
          >
            {CATEGORY_SECTION_LABEL[section]}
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
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-3">
        <InfoCard title="Penilaian" value={category.formatSummary.scoring} />
        <InfoCard
          title="Fase grup"
          value={category.formatSummary.groupStage ?? "Tidak dipakai"}
        />
        <InfoCard
          title="Sistem gugur"
          value={category.formatSummary.knockout ?? "Tidak dipakai"}
        />
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Babak kompetisi</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          {stages.length === 0 ? (
            <p className="text-sm text-slate-500">
              Babak belum dipublikasikan.
            </p>
          ) : (
            stages.map((stage) => (
              <div key={stage.id} className="rounded-xl bg-slate-50 p-4">
                <div className="flex justify-between gap-2">
                  <strong>
                    {stage.sequence}. {stage.name}
                  </strong>
                  <StatusBadge status={stage.status} />
                </div>
                <p className="mt-1 text-sm text-slate-500">
                  {stage.type === "GROUP" ? "Fase grup" : "Sistem gugur"}
                </p>
              </div>
            ))
          )}
        </CardContent>
      </Card>
      <TeamCards teams={teams} />
    </div>
  );
}

export function TeamCards({ teams }: { teams: Team[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Tim dan peserta</CardTitle>
        <CardDescription>{teams.length} tim bertanding.</CardDescription>
      </CardHeader>
      <CardContent>
        {teams.length === 0 ? (
          <p className="text-sm text-slate-500">
            Belum ada tim yang dipublikasikan.
          </p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {teams.map((team) => (
              <div
                key={team.id}
                className="rounded-xl border border-slate-200 p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <strong>{team.displayName}</strong>
                  {team.seed ? (
                    <Badge variant="secondary">Unggulan {team.seed}</Badge>
                  ) : null}
                </div>
                <p className="mt-1 text-sm text-slate-500">
                  {team.members
                    .map(
                      (member) =>
                        member.player.displayName ?? member.player.fullName,
                    )
                    .join(" / ")}
                  {team.clubName ? ` · ${team.clubName}` : ""}
                </p>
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
      {groups.map((group) => (
        <Card key={group.id}>
          <CardHeader>
            <div className="flex justify-between gap-2">
              <CardTitle>{group.name}</CardTitle>
              <StatusBadge status={group.status} />
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid gap-2 sm:grid-cols-2">
              {group.memberships.map((membership) => (
                <div
                  key={membership.teamId}
                  className="flex items-center gap-3 rounded-lg bg-slate-50 p-3"
                >
                  <span className="grid size-7 place-items-center rounded-full bg-white text-sm font-bold">
                    {membership.position}
                  </span>
                  <span className="font-medium">
                    {names.get(membership.teamId) ?? "Tim tidak tersedia"}
                  </span>
                </div>
              ))}
            </div>
            <PublicMatches
              matches={matches.filter((match) => match.groupId === group.id)}
              teams={teams}
              courts={[]}
              slug={slug}
              compact
            />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export function StandingsView({
  standings,
  teams,
}: {
  standings: CategoryStandings;
  teams: Team[];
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
      {standings.tables.map((table) => (
        <Card key={table.groupId}>
          <CardHeader>
            <div className="flex justify-between gap-2">
              <CardTitle>{table.groupName}</CardTitle>
              <Badge variant="secondary">
                {table.isComplete ? "Selesai" : "Berjalan"}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="overflow-x-auto">
              {/* The status sits under the team name and phones drop the game column, so the table fits without sideways scrolling. */}
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-slate-500">
                    <th className="p-2">#</th>
                    <th className="p-2">Tim</th>
                    <th className="p-2 text-center" title="Main">
                      M
                    </th>
                    <th className="p-2 text-center" title="Menang">
                      Mn
                    </th>
                    <th className="p-2 text-center" title="Kalah">
                      K
                    </th>
                    <th className="hidden p-2 text-center sm:table-cell">Gim</th>
                    <th className="p-2 text-center">Poin</th>
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map((row) => {
                    const status = (
                      <Badge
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
                      <tr key={row.teamId} className="border-b last:border-0">
                        <td className="p-2 font-bold">{row.rank}</td>
                        <td className="p-2 font-medium">
                          {names.get(row.teamId) ?? "Tim tidak tersedia"}
                          <div className="mt-1">{status}</div>
                        </td>
                        <td className="p-2 text-center">{row.played}</td>
                        <td className="p-2 text-center">{row.wins}</td>
                        <td className="p-2 text-center">{row.losses}</td>
                        <td className="hidden p-2 text-center sm:table-cell">
                          {row.setsWon}–{row.setsLost}
                        </td>
                        <td className="p-2 text-center font-bold">
                          {row.matchPoints}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {table.unresolvedTies.map((tie) => (
              <div
                key={tie.tieGroupId}
                role="alert"
                className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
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

export function PublicMatches({
  matches,
  teams,
  courts,
  slug,
  compact = false,
  mode = "all",
}: {
  matches: MatchSummary[];
  teams: Team[];
  courts: Court[];
  slug: string;
  compact?: boolean;
  mode?: "all" | "upcoming" | "completed";
}) {
  const names = teamNames(teams);
  const courtNames = new Map(courts.map((court) => [court.id, court.name]));
  const visible = matches.filter(
    (match) =>
      mode === "all" ||
      (mode === "completed"
        ? match.status === "COMPLETED"
        : match.status !== "COMPLETED" && match.status !== "CANCELLED"),
  );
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
    <div className={compact ? "space-y-2" : "grid gap-4 md:grid-cols-2"}>
      {visible.map((match) => (
        <div
          key={match.id}
          className="rounded-xl border border-slate-200 bg-white p-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                {match.roundLabel}
              </p>
              <p className="mt-1 text-sm text-slate-500">
                {match.scheduledAt
                  ? new Date(match.scheduledAt).toLocaleString("id-ID")
                  : "Jam belum dijadwalkan"}{" "}
                ·{" "}
                {match.courtId
                  ? (courtNames.get(match.courtId) ??
                    "Lapangan sudah ditentukan")
                  : "Lapangan belum ditentukan"}
              </p>
            </div>
            <StatusBadge status={match.status} />
          </div>
          <div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center">
            <div>
              <strong>
                {match.homeTeamId
                  ? (names.get(match.homeTeamId) ?? "Belum ditentukan")
                  : "Belum ditentukan"}
              </strong>
              {match.status === "COMPLETED" &&
              match.resultType !== "WALKOVER" ? (
                <p className="text-xl font-black">{match.homeSetsWon}</p>
              ) : null}
            </div>
            <span className="text-slate-400">vs</span>
            <div>
              <strong>
                {match.awayTeamId
                  ? (names.get(match.awayTeamId) ?? "Belum ditentukan")
                  : "Belum ditentukan"}
              </strong>
              {match.status === "COMPLETED" &&
              match.resultType !== "WALKOVER" ? (
                <p className="text-xl font-black">{match.awaySetsWon}</p>
              ) : null}
            </div>
          </div>
          {match.status === "COMPLETED" ? (
            <p className="mt-3 text-center text-sm text-slate-600">
              {resultLabel(match, names)}
            </p>
          ) : null}
          <Button asChild variant="outline" size="sm" className="mt-4 w-full">
            <Link href={`/tournaments/${slug}/matches/${match.id}`}>
              Detail pertandingan
            </Link>
          </Button>
        </div>
      ))}
    </div>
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
        <Card className="border-amber-300 bg-amber-50">
          <CardContent className="flex items-center gap-3 p-5">
            <Trophy className="size-8 text-amber-600" />
            <div>
              <p className="text-sm font-semibold uppercase text-amber-800">
                Juara
              </p>
              <p className="text-xl font-black">
                {names.get(view.championTeamId) ?? "Tim tidak tersedia"}
              </p>
            </div>
          </CardContent>
        </Card>
      ) : null}
      {sections.map((section) => {
        const rounds = view.bracket.rounds.filter(
          (round) => round.section === section,
        );
        if (rounds.length === 0) return null;
        return (
          <section key={section}>
            <h2 className="mb-3 text-xl font-bold">
              {section === "MAIN" ? "Bagan utama" : "Perebutan juara 3"}
            </h2>
            <div className="flex gap-4 overflow-x-auto pb-4">
              {rounds.map((round) => (
                <div
                  key={`${section}-${round.roundNumber}`}
                  className="w-72 shrink-0"
                >
                  <h3 className="mb-2 font-semibold">{round.name}</h3>
                  <div className="space-y-3">
                    {view.bracket.slots
                      .filter(
                        (slot) =>
                          slot.section === section &&
                          slot.roundNumber === round.roundNumber,
                      )
                      .map((slot) => {
                        const match = view.matches.find(
                          (candidate) => candidate.bracketSlotId === slot.id,
                        );
                        const target = slot.feedsIntoSlotId
                          ? slotsById.get(slot.feedsIntoSlotId)
                          : undefined;
                        return (
                          <Card key={slot.id}>
                            <CardContent className="p-4">
                              <p className="text-xs font-semibold text-slate-500">
                                Babak {slot.roundNumber} · Posisi{" "}
                                {slot.slotIndex}
                              </p>
                              <p className="mt-2 font-semibold">
                                {slot.isBye
                                  ? "Bye"
                                  : slot.teamId
                                    ? (names.get(slot.teamId) ??
                                      "Tim tidak tersedia")
                                    : "Menunggu peserta"}
                              </p>
                              {slot.seedNumber ? (
                                <p className="text-xs text-slate-500">
                                  Unggulan {slot.seedNumber}
                                </p>
                              ) : null}
                              {match ? (
                                <div className="mt-3 border-t pt-3 text-sm">
                                  <p>
                                    {match.homeTeamId
                                      ? (names.get(match.homeTeamId) ??
                                        "Belum ditentukan")
                                      : "Belum ditentukan"}{" "}
                                    {match.status === "COMPLETED"
                                      ? match.homeSetsWon
                                      : ""}
                                  </p>
                                  <p>
                                    {match.awayTeamId
                                      ? (names.get(match.awayTeamId) ??
                                        "Belum ditentukan")
                                      : "Belum ditentukan"}{" "}
                                    {match.status === "COMPLETED"
                                      ? match.awaySetsWon
                                      : ""}
                                  </p>
                                  <Link
                                    href={`/tournaments/${slug}/matches/${match.id}`}
                                    className="mt-2 inline-block font-semibold text-brand-800 hover:underline"
                                  >
                                    Lihat pertandingan
                                  </Link>
                                </div>
                              ) : null}
                              {target ? (
                                <p className="mt-3 text-xs text-slate-500">
                                  Maju ke babak {target.roundNumber} · posisi{" "}
                                  {target.slotIndex}
                                </p>
                              ) : !round.hasMatches ? (
                                <p className="mt-3 text-xs text-slate-500">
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
}: {
  match: MatchDetail;
  category: CategoryDetail;
  tournament: TournamentDetail;
  teams: Team[];
}) {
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
  return (
    <div className="space-y-5">
      <div>
        <Link
          href={`/tournaments/${tournament.slug}/category/${category.id}/matches`}
          className="text-sm font-semibold text-brand-800 hover:underline"
        >
          ← Pertandingan {category.name}
        </Link>
        <div className="mt-3 flex justify-between gap-3">
          <div>
            <p className="text-sm text-slate-500">
              {tournament.name} · {category.name}
            </p>
            <h1 className="text-3xl font-black">{match.roundLabel}</h1>
            <p className="mt-1 text-slate-600">
              {match.scheduledAt
                ? new Date(match.scheduledAt).toLocaleString("id-ID")
                : "Jam belum dijadwalkan"}{" "}
              · {court}
            </p>
          </div>
          <StatusBadge status={match.status} />
        </div>
      </div>
      <Card>
        <CardContent className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 p-6 text-center">
          <div>
            <p className="font-bold">{home}</p>
            <p className="mt-2 text-4xl font-black">
              {match.resultType === "WALKOVER" ? "—" : match.homeSetsWon}
            </p>
          </div>
          <span className="text-slate-400">vs</span>
          <div>
            <p className="font-bold">{away}</p>
            <p className="mt-2 text-4xl font-black">
              {match.resultType === "WALKOVER" ? "—" : match.awaySetsWon}
            </p>
          </div>
        </CardContent>
      </Card>
      {match.status === "COMPLETED" ? (
        <Card>
          <CardHeader>
            <CardTitle>Hasil</CardTitle>
            <CardDescription>{resultLabel(match, names)}</CardDescription>
          </CardHeader>
          <CardContent>
            {match.sets.length === 0 ? (
              <p className="text-sm text-slate-500">
                Tidak ada skor reli yang dicatat untuk hasil ini.
              </p>
            ) : (
              <div className="space-y-2">
                {match.sets.map((set) => (
                  <div
                    key={set.setNumber}
                    className="grid grid-cols-[1fr_auto_auto_auto] gap-3 rounded-lg bg-slate-50 p-3"
                  >
                    <span>Gim {set.setNumber}</span>
                    <strong>{set.homeScore}</strong>
                    <span>–</span>
                    <strong>{set.awayScore}</strong>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      ) : (
        <EmptyState
          title="Pertandingan belum selesai"
          description="Hasil dan skor per gim akan muncul di sini setelah pertandingan selesai."
        />
      )}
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
function InfoCard({ title, value }: { title: string; value: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{value}</CardDescription>
      </CardHeader>
    </Card>
  );
}
function teamNames(teams: Team[]) {
  return new Map(teams.map((team) => [team.id, team.displayName]));
}
