"use client";

import type {
  MatchSummary,
  TournamentStatus,
  TournamentSummary,
} from "@tournament/contracts";
import {
  Activity,
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  Clock3,
  ListChecks,
  MapPin,
  Plus,
  Settings2,
  Trophy,
  UserRound,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";

import { errorMessage } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { CourtLines, Shuttlecock } from "@/components/public/court-art";
import { CountUp } from "@/components/ui/count-up";
import { ErrorState } from "@/components/ui/states";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import { dateRange } from "@/lib/dates";
import { tournamentStatusLabel } from "@/lib/labels";
import { cn } from "@/lib/utils";

/** Statuses whose matches are worth loading for progress; earlier ones have no fixtures yet. */
const TRACKED_STATUSES: TournamentStatus[] = [
  "IN_PROGRESS",
  "REGISTRATION_CLOSED",
  "COMPLETED",
];
/** Caps the per-tournament match requests the dashboard fans out. */
const MAX_TRACKED = 8;

const STATUS_ORDER: TournamentStatus[] = [
  "DRAFT",
  "REGISTRATION_OPEN",
  "REGISTRATION_CLOSED",
  "IN_PROGRESS",
  "COMPLETED",
  "CANCELLED",
];

const STATUS_DOT: Record<TournamentStatus, string> = {
  DRAFT: "bg-slate-300",
  REGISTRATION_OPEN: "bg-accent-400",
  REGISTRATION_CLOSED: "bg-slate-500",
  IN_PROGRESS: "bg-brand-500 motion-safe:animate-pulse",
  COMPLETED: "bg-brand-800",
  CANCELLED: "bg-red-500",
};

const QUICK_LINKS: {
  href: string;
  label: string;
  description: string;
  icon: LucideIcon;
}[] = [
  {
    href: "/admin/tournaments",
    label: "Turnamen",
    description:
      "Tahapan turnamen, kategori, format, undian, dan jalannya kompetisi.",
    icon: Trophy,
  },
  {
    href: "/admin/matches",
    label: "Pertandingan",
    description: "Jadwal, status, lapangan, dan pencatat skor.",
    icon: ListChecks,
  },
  {
    href: "/admin/registrations",
    label: "Pendaftaran",
    description:
      "Pendaftaran per kategori, keputusan status, dan pembentukan tim.",
    icon: Settings2,
  },
  {
    href: "/admin/players",
    label: "Pemain",
    description: "Data pemain dan detail daftar pemain.",
    icon: UserRound,
  },
  {
    href: "/admin/teams",
    label: "Tim dan pasangan",
    description:
      "Anggota, unggulan, data tim, pengunduran diri, dan diskualifikasi.",
    icon: UsersRound,
  },
  {
    href: "/admin/courts",
    label: "Lapangan",
    description: "Lapangan tiap turnamen dan ketersediaannya.",
    icon: MapPin,
  },
];

function stagger(index: number, step = 70): CSSProperties {
  return { animationDelay: `${index * step}ms` };
}

export function DashboardView() {
  const { api, user, currentCommunity, currentCommunityId } = useAuth();
  const resource = useAdminResource(async () => {
    if (!currentCommunityId) return null;
    const [tournaments, players] = await Promise.all([
      adminApi.tournaments.list(api, { communityId: currentCommunityId }),
      adminApi.players.search(api, {
        communityId: currentCommunityId,
        pageSize: 1,
      }),
    ]);
    const tracked = tournaments.data
      .filter((tournament) => TRACKED_STATUSES.includes(tournament.status))
      .slice(0, MAX_TRACKED);
    // One failing tournament must not blank the whole dashboard, so each request settles on its own.
    const results = await Promise.allSettled(
      tracked.map((tournament) =>
        adminApi.matches.list(api, { tournamentId: tournament.id }),
      ),
    );
    const matchesByTournament = new Map<string, MatchSummary[]>();
    results.forEach((result, index) => {
      if (result.status === "fulfilled")
        matchesByTournament.set(tracked[index].id, result.value.data);
    });
    return {
      tournaments: tournaments.data,
      playerCount: players.meta.pagination.total,
      matchesByTournament,
    };
  }, [api, currentCommunityId]);

  if (resource.error)
    return <ErrorState description={errorMessage(resource.error)} />;
  const data = resource.data;
  const loading = resource.loading || data === null;

  const tournaments = data?.tournaments ?? [];
  const matches = data ? [...data.matchesByTournament.values()].flat() : [];
  const countMatches = (status: MatchSummary["status"]) =>
    matches.filter((match) => match.status === status).length;
  const live = countMatches("IN_PROGRESS");
  const completed = countMatches("COMPLETED");
  const playable = matches.length - countMatches("CANCELLED");
  const completion =
    playable === 0 ? null : Math.round((completed / playable) * 100);
  const activeTournaments = tournaments.filter(
    (tournament) =>
      !["DRAFT", "COMPLETED", "CANCELLED"].includes(tournament.status),
  ).length;
  const firstName = user?.fullName.trim().split(/\s+/)[0];

  const stats: {
    label: string;
    value: number;
    note: string;
    icon: LucideIcon;
    highlight?: boolean;
  }[] = [
    {
      label: "Turnamen",
      value: tournaments.length,
      note: `${activeTournaments} sedang aktif`,
      icon: Trophy,
    },
    {
      label: "Pertandingan live",
      value: live,
      note: live > 0 ? "Sedang dimainkan" : "Tidak ada yang berjalan",
      icon: Activity,
      highlight: live > 0,
    },
    {
      label: "Pemain terdaftar",
      value: data?.playerCount ?? 0,
      note: "Di direktori komunitas",
      icon: UsersRound,
    },
    {
      label: "Pertandingan selesai",
      value: completed,
      note: `dari ${playable} pertandingan`,
      icon: CheckCircle2,
    },
  ];

  const recent = [...tournaments]
    .sort(
      (a, b) =>
        Number(b.status === "IN_PROGRESS") -
          Number(a.status === "IN_PROGRESS") ||
        (b.startDate ?? "").localeCompare(a.startDate ?? ""),
    )
    .slice(0, 5);
  const statusCounts = STATUS_ORDER.map((status) => ({
    status,
    count: tournaments.filter((tournament) => tournament.status === status)
      .length,
  }));
  const maxStatusCount = Math.max(
    1,
    ...statusCounts.map((entry) => entry.count),
  );

  return (
    <div className="space-y-6">
      <div className="grid gap-6 xl:grid-cols-3">
        {/* Hero */}
        <section className="relative min-w-0 overflow-hidden rounded-3xl bg-gradient-to-br from-slate-950 via-brand-950 to-brand-900 p-6 text-white shadow-xl shadow-brand-950/20 motion-safe:animate-scale-in sm:p-8 xl:col-span-2">
          <div className="pointer-events-none absolute -top-28 -left-20 size-72 rounded-full bg-brand-500/20 blur-3xl" />
          <div className="relative grid items-center gap-8 md:grid-cols-[1.2fr_1fr]">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-brand-300">
                {currentCommunity?.name ?? "Dasbor operasional"}
              </p>
              <h1 className="mt-3 text-3xl font-black leading-tight tracking-tight sm:text-4xl">
                {firstName ? <>Halo, {firstName}!</> : "Pusat kendali turnamen"}
              </h1>
              <p className="mt-3 max-w-md text-sm leading-6 text-slate-300">
                Pantau jalannya turnamen, pertandingan, dan peserta komunitas
                Anda dari satu tempat.
              </p>
              <div className="mt-6 flex flex-wrap gap-2">
                <Link
                  href="/admin/tournaments"
                  className="inline-flex items-center gap-2 rounded-full bg-accent-400 px-4 py-2.5 text-sm font-bold text-slate-950 transition-all hover:-translate-y-0.5 hover:bg-accent-300 hover:shadow-lg hover:shadow-accent-400/30"
                >
                  <Plus className="size-4" />
                  Kelola turnamen
                </Link>
                <Link
                  href="/admin/matches"
                  className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-4 py-2.5 text-sm font-semibold transition-colors hover:bg-white/20"
                >
                  <ListChecks className="size-4" />
                  Pertandingan
                </Link>
              </div>
            </div>
            <div className="relative hidden md:block" aria-hidden="true">
              <div className="rounded-2xl bg-gradient-to-br from-brand-600 to-brand-800 p-3 shadow-2xl [transform:perspective(900px)_rotateX(20deg)_rotateZ(-4deg)]">
                <CourtLines className="w-full text-white/80" />
              </div>
              <Shuttlecock className="absolute -top-8 right-2 size-16 text-white drop-shadow-xl motion-safe:animate-float" />
              {live > 0 && (
                <div className="absolute -bottom-4 left-2 flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-xs font-bold text-slate-950 shadow-xl motion-safe:animate-fade-up">
                  <span className="size-2 rounded-full bg-red-600 motion-safe:animate-pulse" />
                  {live} pertandingan live
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Completion */}
        <section
          className="flex min-w-0 flex-col rounded-3xl border border-slate-200 bg-white p-5 shadow-sm motion-safe:animate-fade-up sm:p-6"
          style={stagger(1)}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-bold text-slate-950">Penyelesaian</h2>
              <p className="text-sm text-slate-500">
                Pertandingan turnamen yang berjalan
              </p>
            </div>
            <span className="grid size-10 place-items-center rounded-xl bg-brand-50 text-brand-700">
              <CheckCircle2 className="size-5" />
            </span>
          </div>
          <p className="mt-6 text-5xl font-black tracking-tight text-slate-950">
            {loading ? (
              <Skeleton className="h-12 w-28" />
            ) : completion === null ? (
              "—"
            ) : (
              <CountUp value={completion} suffix="%" />
            )}
          </p>
          <div
            className="mt-4 h-3 overflow-hidden rounded-full bg-slate-100"
            role="meter"
            aria-label="Penyelesaian pertandingan"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={completion ?? 0}
          >
            <div
              className="h-full origin-left rounded-full bg-gradient-to-r from-brand-500 to-brand-700 motion-safe:animate-grow-x"
              style={{ width: `${completion ?? 0}%` }}
            />
          </div>
          <div className="mt-auto grid grid-cols-3 gap-2 pt-6 text-center">
            <MiniStat
              icon={Activity}
              label="Live"
              value={live}
              loading={loading}
            />
            <MiniStat
              icon={Clock3}
              label="Menunggu"
              value={countMatches("SCHEDULED") + countMatches("READY")}
              loading={loading}
            />
            <MiniStat
              icon={CheckCircle2}
              label="Selesai"
              value={completed}
              loading={loading}
            />
          </div>
        </section>
      </div>

      {/* KPI tiles */}
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        {stats.map((stat, index) => (
          <div
            key={stat.label}
            style={stagger(index + 2)}
            className={cn(
              "group relative min-w-0 overflow-hidden rounded-3xl border p-4 shadow-sm sm:p-5 transition-all duration-300 hover:-translate-y-1 hover:shadow-lg motion-safe:animate-fade-up",
              stat.highlight
                ? "border-brand-300 bg-brand-50 hover:shadow-brand-900/10"
                : "border-slate-200 bg-white hover:shadow-slate-900/5",
            )}
          >
            <div className="flex items-start justify-between gap-2">
              <p className="text-sm font-medium text-slate-600">{stat.label}</p>
              <span
                className={cn(
                  "grid size-9 place-items-center rounded-xl transition-transform duration-300 group-hover:scale-110 group-hover:rotate-6",
                  stat.highlight
                    ? "bg-brand-600 text-white"
                    : "bg-slate-100 text-slate-600",
                )}
              >
                <stat.icon className="size-4" />
              </span>
            </div>
            <p className="mt-3 text-3xl font-black tracking-tight text-slate-950 sm:text-4xl">
              {loading ? (
                <Skeleton className="h-9 w-16" />
              ) : (
                <CountUp value={stat.value} />
              )}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {loading ? " " : stat.note}
            </p>
          </div>
        ))}
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        {/* Recent tournaments */}
        <Panel
          title="Turnamen"
          description="Yang sedang berjalan ditampilkan lebih dulu"
          className="xl:col-span-2"
          style={stagger(6)}
          action={
            <Link
              href="/admin/tournaments"
              className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700 hover:underline"
            >
              Semua
              <ArrowRight className="size-4" />
            </Link>
          }
        >
          {loading ? (
            <div className="space-y-3">
              {[0, 1, 2].map((key) => (
                <Skeleton key={key} className="h-16 w-full" />
              ))}
            </div>
          ) : recent.length === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-slate-200 p-8 text-center">
              <Trophy className="size-8 text-slate-300" />
              <p className="text-sm text-slate-500">
                Belum ada turnamen di komunitas ini.
              </p>
              <Link
                href="/admin/tournaments"
                className="text-sm font-semibold text-brand-700 hover:underline"
              >
                Buat turnamen pertama →
              </Link>
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {recent.map((tournament, index) => (
                <TournamentRow
                  key={tournament.id}
                  tournament={tournament}
                  matches={data?.matchesByTournament.get(tournament.id)}
                  style={stagger(index + 7, 60)}
                />
              ))}
            </ul>
          )}
        </Panel>

        {/* Status breakdown */}
        <Panel
          title="Status turnamen"
          description="Jumlah turnamen per tahap"
          style={stagger(7)}
        >
          {loading ? (
            <div className="space-y-4">
              {STATUS_ORDER.map((status) => (
                <Skeleton key={status} className="h-8 w-full" />
              ))}
            </div>
          ) : (
            <ul className="space-y-4">
              {statusCounts.map(({ status, count }) => (
                <li
                  key={status}
                  title={`${tournamentStatusLabel[status]}: ${count} turnamen`}
                >
                  <div className="flex items-center justify-between text-sm">
                    <span className="flex items-center gap-2 text-slate-600">
                      <span
                        className={cn(
                          "size-2 rounded-full",
                          STATUS_DOT[status],
                        )}
                      />
                      {tournamentStatusLabel[status]}
                    </span>
                    <span className="font-bold tabular-nums text-slate-950">
                      {count}
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full origin-left rounded-full bg-brand-600 motion-safe:animate-grow-x"
                      style={{ width: `${(count / maxStatusCount) * 100}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* Quick links */}
      <section>
        <h2 className="mb-4 text-lg font-bold text-slate-950">Menu cepat</h2>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {QUICK_LINKS.map(
            ({ href, label, description, icon: Icon }, index) => (
              <Link
                key={href}
                href={href}
                style={stagger(index + 8, 50)}
                className="group relative flex items-start gap-4 overflow-hidden rounded-3xl border border-slate-200 bg-white p-5 shadow-sm transition-all duration-300 hover:-translate-y-1 hover:border-brand-300 hover:shadow-lg hover:shadow-brand-900/5 motion-safe:animate-fade-up"
              >
                <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-brand-50 text-brand-700 transition-all duration-300 group-hover:bg-gradient-to-br group-hover:from-brand-500 group-hover:to-brand-700 group-hover:text-white group-hover:shadow-lg group-hover:shadow-brand-500/30">
                  <Icon className="size-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2 font-bold text-slate-950">
                    {label}
                    <ArrowRight className="size-4 -translate-x-1 text-brand-700 opacity-0 transition-all duration-300 group-hover:translate-x-0 group-hover:opacity-100" />
                  </span>
                  <span className="mt-1 block text-sm leading-5 text-slate-500">
                    {description}
                  </span>
                </span>
              </Link>
            ),
          )}
        </div>
      </section>
    </div>
  );
}

function TournamentRow({
  tournament,
  matches,
  style,
}: {
  tournament: TournamentSummary;
  matches: MatchSummary[] | undefined;
  style: CSSProperties;
}) {
  const playable =
    matches?.filter((match) => match.status !== "CANCELLED") ?? [];
  const done = playable.filter((match) => match.status === "COMPLETED").length;
  const percent =
    playable.length === 0 ? null : Math.round((done / playable.length) * 100);
  return (
    <li style={style} className="motion-safe:animate-fade-up">
      <Link
        href={`/admin/tournaments/${tournament.id}`}
        className="group -mx-3 flex items-center gap-4 rounded-2xl px-3 py-3.5 transition-colors hover:bg-slate-50"
      >
        <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-800 text-white shadow-sm">
          <Trophy className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate font-semibold text-slate-950">
              {tournament.name}
            </p>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  STATUS_DOT[tournament.status],
                )}
              />
              {tournamentStatusLabel[tournament.status]}
            </span>
          </div>
          <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-slate-500">
            <CalendarDays className="size-3.5" />
            {dateRange(tournament.startDate, tournament.endDate)}
            {tournament.venue ? ` · ${tournament.venue}` : ""}
          </p>
          {percent !== null && (
            <div className="mt-2 flex items-center gap-2">
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full origin-left rounded-full bg-brand-600 motion-safe:animate-grow-x"
                  style={{ width: `${percent}%` }}
                />
              </div>
              <span className="text-xs font-semibold tabular-nums text-slate-600">
                {done}/{playable.length}
              </span>
            </div>
          )}
        </div>
        <ArrowRight className="size-4 shrink-0 text-slate-300 transition-all group-hover:translate-x-0.5 group-hover:text-brand-700" />
      </Link>
    </li>
  );
}

function Panel({
  title,
  description,
  action,
  className,
  style,
  children,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <section
      style={style}
      className={cn(
        "min-w-0 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm motion-safe:animate-fade-up sm:p-6",
        className,
      )}
    >
      <div className="mb-5 flex items-start justify-between gap-3">
        <div>
          <h2 className="font-bold text-slate-950">{title}</h2>
          <p className="text-sm text-slate-500">{description}</p>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function MiniStat({
  icon: Icon,
  label,
  value,
  loading,
}: {
  icon: LucideIcon;
  label: string;
  value: number;
  loading: boolean;
}) {
  return (
    <div className="rounded-2xl bg-slate-50 p-3">
      <Icon className="mx-auto size-4 text-slate-400" />
      <p className="mt-1 text-lg font-black text-slate-950">
        {loading ? "–" : <CountUp value={value} />}
      </p>
      <p className="text-[11px] text-slate-500">{label}</p>
    </div>
  );
}

function Skeleton({ className }: { className?: string }) {
  return (
    <span
      className={cn("block animate-pulse rounded-xl bg-slate-100", className)}
    />
  );
}
