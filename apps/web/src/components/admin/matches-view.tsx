"use client";

import type { MatchSummary } from "@tournament/contracts";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { errorMessage } from "@/components/admin/feedback";
import { Field, selectClassName } from "@/components/admin/form-field";
import { TournamentPicker } from "@/components/admin/tournament-picker";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorState, LoadingState, EmptyState } from "@/components/ui/states";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { useRealtimeInvalidation } from "@/hooks/use-realtime-invalidation";
import { adminApi } from "@/lib/api/admin";
import type { ApiClient } from "@/lib/api/client";
import { matchStatusLabel, resultTypeLabel } from "@/lib/labels";
import { isTie, scoreOf } from "@/lib/team-tie";

export interface MatchLookups {
  readonly tournamentId: string;
  readonly teams: Map<string, string>;
  readonly courts: Map<string, string>;
  readonly categories: Map<string, string>;
}

/** Names for the ids a match carries: teams, courts and categories of its tournament. */
export async function loadMatchLookups(
  api: ApiClient,
  scope: { tournamentId?: string | null; categoryId?: string | null },
): Promise<MatchLookups | null> {
  const tournamentId =
    scope.tournamentId ??
    (scope.categoryId
      ? (await adminApi.categories.get(api, scope.categoryId)).tournamentId
      : null);
  if (!tournamentId) return null;
  const [categories, courts] = await Promise.all([
    adminApi.categories.list(api, tournamentId),
    adminApi.courts.list(api, tournamentId),
  ]);
  const teamPages = await Promise.all(
    categories.data.map((category) => adminApi.teams.list(api, category.id)),
  );
  return {
    tournamentId,
    teams: new Map(
      teamPages.flatMap((page) =>
        page.data.map((team) => [team.id, team.displayName] as const),
      ),
    ),
    courts: new Map(courts.data.map((court) => [court.id, court.name])),
    categories: new Map(
      categories.data.map((category) => [category.id, category.name]),
    ),
  };
}

export function MatchesView() {
  const { api } = useAuth();
  const searchParams = useSearchParams();
  const tournamentId = searchParams.get("tournamentId") ?? undefined;
  const categoryId = searchParams.get("categoryId") ?? undefined;
  const [status, setStatus] = useState("");
  const hasFilter = tournamentId !== undefined || categoryId !== undefined;
  const resource = useAdminResource(async () => {
    if (!hasFilter) return null;
    const [matches, lookups] = await Promise.all([
      adminApi.matches
        .list(api, {
          tournamentId,
          categoryId,
          status: status || undefined,
        } as Parameters<typeof adminApi.matches.list>[1])
        .then((result) => result.data),
      loadMatchLookups(api, { tournamentId, categoryId }),
    ]);
    return { matches, lookups };
  }, [api, tournamentId, categoryId, status, hasFilter]);
  const subscription =
    categoryId === undefined
      ? tournamentId === undefined
        ? null
        : { scope: "TOURNAMENT" as const, id: tournamentId }
      : { scope: "CATEGORY" as const, id: categoryId };
  useRealtimeInvalidation(subscription, () => {
    void resource.reload();
  });
  const heading = (
    <PageHeading
      eyebrow="Operasional turnamen"
      title="Pertandingan"
      description="Pantau status, jadwal, lapangan, dan pencatat skor setiap pertandingan."
    />
  );
  if (!hasFilter)
    return (
      <>
        {heading}
        <TournamentPicker
          description="Pilih turnamen untuk melihat pertandingannya."
          linkFor={(id) => `/admin/matches?tournamentId=${id}`}
        />
      </>
    );
  return (
    <>
      {heading}
      <div className="mb-5 max-w-xs">
        <Field label="Filter status">
          <select
            className={selectClassName}
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="">Semua status</option>
            <option value="SCHEDULED">{matchStatusLabel.SCHEDULED}</option>
            <option value="READY">{matchStatusLabel.READY}</option>
            <option value="IN_PROGRESS">Sedang berlangsung</option>
            <option value="COMPLETED">{matchStatusLabel.COMPLETED}</option>
            <option value="CANCELLED">{matchStatusLabel.CANCELLED}</option>
          </select>
        </Field>
      </div>
      {!resource.data ? (
        resource.error ? (
          <ErrorState description={errorMessage(resource.error)} />
        ) : (
          <LoadingState label="Memuat pertandingan…" />
        )
      ) : resource.data.matches.length === 0 ? (
        <EmptyState title="Tidak ada pertandingan" />
      ) : (
        <MatchTable
          matches={resource.data.matches}
          lookups={resource.data.lookups}
        />
      )}
    </>
  );
}

function MatchTable({
  matches,
  lookups,
}: {
  matches: MatchSummary[];
  lookups: MatchLookups | null;
}) {
  const team = (id: string | null) =>
    id === null
      ? "Belum ditentukan"
      : (lookups?.teams.get(id) ?? "Tim tidak dikenal");
  const sorted = [...matches].sort((a, b) =>
    (a.scheduledAt ?? "9999").localeCompare(b.scheduledAt ?? "9999"),
  );
  return (
    <Card>
      <CardContent className="pt-6">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Kategori · putaran</TableHead>
              <TableHead>Peserta</TableHead>
              <TableHead>Hasil</TableHead>
              <TableHead>Jadwal</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((match) => (
              <TableRow key={match.id}>
                <TableCell>
                  <p className="font-medium">
                    {lookups?.categories.get(match.categoryId) ?? "Kategori"}
                  </p>
                  <p className="text-xs text-slate-500">
                    {match.roundLabel}
                    {isTie(match) ? " · beregu" : ""}
                  </p>
                </TableCell>
                <TableCell>
                  <p
                    className={
                      match.winnerTeamId === match.homeTeamId &&
                      match.winnerTeamId !== null
                        ? "font-semibold text-brand-700"
                        : ""
                    }
                  >
                    {team(match.homeTeamId)}
                  </p>
                  <p className="text-xs text-slate-400">vs</p>
                  <p
                    className={
                      match.winnerTeamId === match.awayTeamId &&
                      match.winnerTeamId !== null
                        ? "font-semibold text-brand-700"
                        : ""
                    }
                  >
                    {team(match.awayTeamId)}
                  </p>
                </TableCell>
                <TableCell>
                  <MatchStatusBadge status={match.status} />
                  {(match.status === "COMPLETED" ||
                    match.status === "IN_PROGRESS") && (
                    <p className="mt-1 font-mono text-sm">
                      {scoreOf(match).home}–{scoreOf(match).away}
                      {isTie(match) ? (
                        <span className="ml-1 font-sans text-xs text-slate-500">
                          partai
                        </span>
                      ) : null}
                    </p>
                  )}
                  {match.resultType && match.resultType !== "NORMAL" && (
                    <p className="mt-1 text-xs text-slate-500">
                      {resultTypeLabel[match.resultType]}
                    </p>
                  )}
                </TableCell>
                <TableCell>
                  {match.scheduledAt
                    ? new Date(match.scheduledAt).toLocaleString("id-ID")
                    : "Belum dijadwalkan"}
                  <p className="text-xs text-slate-500">
                    {match.courtId
                      ? (lookups?.courts.get(match.courtId) ?? "Lapangan")
                      : "Belum ada lapangan"}
                  </p>
                </TableCell>
                <TableCell>
                  <Button asChild size="sm" variant="outline">
                    <Link
                      href={`/admin/matches/${match.id}${lookups ? `?tournamentId=${encodeURIComponent(lookups.tournamentId)}` : ""}`}
                    >
                      Kelola
                    </Link>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function MatchStatusBadge({ status }: { status: MatchSummary["status"] }) {
  const style = {
    SCHEDULED: "bg-amber-50 text-amber-800 ring-amber-600/20",
    READY: "bg-emerald-50 text-emerald-800 ring-emerald-600/20",
    IN_PROGRESS: "bg-sky-50 text-sky-800 ring-sky-600/20",
    COMPLETED: "bg-slate-100 text-slate-700 ring-slate-600/15",
    CANCELLED: "bg-rose-50 text-rose-800 ring-rose-600/20",
  }[status];
  const dotStyle = {
    SCHEDULED: "bg-amber-500",
    READY: "bg-emerald-500",
    IN_PROGRESS: "bg-sky-500 motion-safe:animate-pulse",
    COMPLETED: "bg-slate-400",
    CANCELLED: "bg-rose-500",
  }[status];

  return (
    <Badge
      variant="outline"
      className={`gap-1.5 border-0 px-2.5 py-1 ring-1 ring-inset ${style}`}
    >
      <span aria-hidden="true" className={`size-1.5 rounded-full ${dotStyle}`} />
      {matchStatusLabel[status]}
    </Badge>
  );
}
