"use client";

import type { MatchStatus } from "@tournament/contracts";
import { CalendarClock, MapPin, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { errorMessage } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { scorerApi } from "@/lib/api/scorer";
import { matchStatusLabel } from "@/lib/labels";
import { rubberStatus, rubberTitle } from "@/lib/team-tie";

const filters: Array<{ label: string; value: "" | MatchStatus }> = [
  { label: "Semua", value: "" },
  { label: "Akan datang", value: "SCHEDULED" },
  { label: "Siap main", value: "READY" },
  { label: "Live", value: "IN_PROGRESS" },
  { label: "Selesai", value: "COMPLETED" },
];

export function AssignedMatchesView() {
  const { api } = useAuth();
  const [status, setStatus] = useState<"" | MatchStatus>("SCHEDULED");
  const resource = useAdminResource(
    () => scorerApi.assigned(api, status || undefined),
    [api, status],
  );

  return (
    <div className="space-y-4">
      <PageHeading
        eyebrow="Skor"
        title="Pertandingan saya"
        description="Buka pertandingan untuk mencatat skornya."
        action={
          <Button
            variant="outline"
            onClick={() => void resource.reload()}
            disabled={resource.loading}
          >
            <RefreshCw className="size-4" />
            Muat ulang
          </Button>
        }
      />
      <div
        className="scrollbar-none flex gap-2 overflow-x-auto pb-1"
        aria-label="Saring status pertandingan"
      >
        {filters.map((filter) => (
          <Button
            key={filter.label}
            size="sm"
            variant={status === filter.value ? "default" : "outline"}
            onClick={() => setStatus(filter.value)}
          >
            {filter.label}
          </Button>
        ))}
      </div>
      {resource.data === null && resource.loading ? (
        <LoadingState label="Memuat pertandingan…" />
      ) : null}
      {resource.error && resource.data === null ? (
        <div className="space-y-3">
          <ErrorState
            title="Daftar pertandingan tidak bisa dimuat"
            description={errorMessage(resource.error)}
          />
          <Button onClick={() => void resource.reload()}>Coba lagi</Button>
        </div>
      ) : null}
      {resource.data?.data.length === 0 ? (
        <EmptyState
          title="Belum ada pertandingan"
          description="Pertandingan yang ditugaskan ke Anda — langsung, per lapangan, atau per kategori — akan muncul di sini."
        />
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {resource.data?.data.map((match) => (
          <Card key={match.id} className="overflow-hidden">
            <CardHeader className="pb-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">
                    {match.context.tournament.name}
                  </p>
                  <CardTitle className="mt-1 text-lg">
                    {match.context.category.name} ·{" "}
                    {match.kind === "RUBBER" && match.context.tie
                      ? `${match.context.tie.roundLabel} · ${rubberTitle(match)}`
                      : match.roundLabel}
                  </CardTitle>
                </div>
                <Badge
                  variant={
                    match.status === "CANCELLED"
                      ? "destructive"
                      : match.status === "IN_PROGRESS"
                        ? "default"
                        : "secondary"
                  }
                >
                  {match.kind === "RUBBER" && match.context.tie
                    ? rubberStatus(match, { status: match.context.tie.status, resultType: null }).label
                    : matchStatusLabel[match.status]}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center">
                <p className="font-semibold">
                  {match.context.homeTeam?.displayName ?? "Belum ditentukan"}
                </p>
                <span className="text-xs text-slate-400">vs</span>
                <p className="font-semibold">
                  {match.context.awayTeam?.displayName ?? "Belum ditentukan"}
                </p>
              </div>
              {match.kind === "RUBBER" && match.context.tie ? (
                <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-sm">
                  <p>
                    Skor partai beregu{" "}
                    <strong className="font-mono">
                      {match.context.tie.homeRubbersWon}–{match.context.tie.awayRubbersWon}
                    </strong>
                  </p>
                  {match.context.lineup ? (
                    <p className="text-slate-700">
                      {match.context.lineup.home.join(" / ")}{" "}
                      <span className="text-slate-400">vs</span>{" "}
                      {match.context.lineup.away.join(" / ")}
                    </p>
                  ) : match.status === "SCHEDULED" || match.status === "READY" ? (
                    <p className="text-amber-800">Susunan pemain belum diisi panitia.</p>
                  ) : null}
                  {match.status === "CANCELLED" &&
                  match.context.tie.status === "COMPLETED" ? (
                    <p className="text-slate-500">
                      Pemenang beregu sudah ditentukan; partai ini tidak dimainkan.
                    </p>
                  ) : null}
                </div>
              ) : null}
              <div className="grid gap-1 text-sm text-slate-600">
                <p className="flex items-center gap-2">
                  <MapPin className="size-4" />
                  {match.context.court?.name ?? "Lapangan belum ditentukan"}
                </p>
                <p className="flex items-center gap-2">
                  <CalendarClock className="size-4" />
                  {match.scheduledAt
                    ? new Date(match.scheduledAt).toLocaleString("id-ID")
                    : "Jam belum dijadwalkan"}
                </p>
              </div>
              <Button asChild className="w-full" size="lg">
                <Link href={`/scorer/matches/${match.id}`}>
                  Buka pertandingan
                </Link>
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
