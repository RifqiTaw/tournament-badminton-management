"use client";

import type { MatchStatus } from "@tournament/contracts";
import { Activity, ArrowRight, CalendarClock, Check, LayoutGrid, MapPin, Medal, RefreshCw, type LucideIcon } from "lucide-react";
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

const filters: Array<{ label: string; value: "" | MatchStatus; icon: LucideIcon }> = [
  { label: "Semua", value: "", icon: LayoutGrid },
  { label: "Akan datang", value: "SCHEDULED", icon: CalendarClock },
  { label: "Siap main", value: "READY", icon: Check },
  { label: "Live", value: "IN_PROGRESS", icon: Activity },
  { label: "Selesai", value: "COMPLETED", icon: Medal },
];

export function AssignedMatchesView() {
  const { api } = useAuth();
  const [status, setStatus] = useState<"" | MatchStatus>("SCHEDULED");
  const resource = useAdminResource(
    () => scorerApi.assigned(api, status || undefined),
    [api, status],
  );

  return (
    <div className="min-w-0 space-y-6">
      <PageHeading
        eyebrow="Skor"
        title="Pertandingan saya"
        description="Buka pertandingan untuk mencatat skornya."
        action={
          <Button
            variant="outline"
            className="rounded-xl bg-white shadow-sm"
            onClick={() => void resource.reload()}
            disabled={resource.loading}
          >
            <RefreshCw aria-hidden="true" className={`size-4 ${resource.loading ? "motion-safe:animate-spin" : ""}`} />
            Muat ulang
          </Button>
        }
      />
      <div
        className="scrollbar-none flex gap-1 overflow-x-auto rounded-2xl border border-white bg-white/80 p-2 shadow-lg shadow-slate-900/5 motion-safe:animate-fade-up sm:gap-2"
        role="group"
        aria-label="Saring status pertandingan"
      >
        {filters.map((filter) => (
          <Button
            key={filter.label}
            type="button"
            variant="ghost"
            aria-pressed={status === filter.value}
            className={`group h-auto min-h-11 shrink-0 justify-center gap-2 whitespace-nowrap rounded-xl px-4 py-3 text-sm font-semibold transition-colors duration-200 sm:flex-1 motion-reduce:transition-none ${status === filter.value ? "bg-brand-800 text-white shadow-md shadow-brand-950/20 hover:bg-brand-900 hover:text-white" : "text-slate-500 hover:bg-brand-50 hover:text-brand-800"}`}
            onClick={() => setStatus(filter.value)}
          >
            <filter.icon aria-hidden="true" className="size-4 motion-safe:transition-transform motion-safe:duration-200 motion-safe:group-hover:-translate-y-0.5" />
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
      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3" aria-busy={resource.loading}>
        {resource.data?.data.map((match, index) => (
          <Card key={match.id} style={{ animationDelay: `${Math.min(index, 5) * 60}ms` }} className={`group flex min-w-0 flex-col overflow-hidden rounded-3xl shadow-lg shadow-slate-900/5 transition-shadow duration-300 hover:shadow-xl hover:shadow-brand-900/10 motion-safe:animate-fade-up motion-reduce:transition-none ${match.status === "IN_PROGRESS" ? "border-brand-300 ring-1 ring-brand-100" : "border-slate-200/80"}`}>
            <div aria-hidden="true" className={`h-1 ${match.status === "IN_PROGRESS" ? "bg-gradient-to-r from-brand-700 via-brand-400 to-accent-300" : "bg-gradient-to-r from-brand-200 to-brand-50"}`} />
            <CardHeader className="gap-3 bg-gradient-to-br from-brand-50/60 via-white to-white p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 basis-36">
                  <p className="break-words text-[10px] font-bold uppercase tracking-widest text-brand-700">
                    {match.context.tournament.name}
                  </p>
                  <CardTitle className="mt-2 break-words text-base leading-snug">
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
                  {match.status === "IN_PROGRESS" ? <span aria-hidden="true" className="mr-1.5 size-1.5 rounded-full bg-current motion-safe:animate-pulse" /> : null}
                  {match.kind === "RUBBER" && match.context.tie
                    ? rubberStatus(match, {
                        status: match.context.tie.status,
                        resultType: null,
                      }).label
                    : matchStatusLabel[match.status]}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col gap-4 px-5 pb-5">
              <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 rounded-2xl border border-slate-100 bg-slate-50/80 p-4 text-center">
                <p className="min-w-0 break-words text-sm font-bold leading-relaxed text-slate-800">
                  {match.context.homeTeam?.displayName ?? "Belum ditentukan"}
                </p>
                <span className="text-[10px] font-bold uppercase text-slate-400">vs</span>
                <p className="min-w-0 break-words text-sm font-bold leading-relaxed text-slate-800">
                  {match.context.awayTeam?.displayName ?? "Belum ditentukan"}
                </p>
              </div>
              {match.kind === "RUBBER" && match.context.tie ? (
                <div className="space-y-2 break-words rounded-2xl border border-brand-100 bg-brand-50/60 p-4 text-sm">
                  <p>
                    Skor partai beregu{" "}
                    <strong className="font-mono">
                      {match.context.tie.homeRubbersWon}–
                      {match.context.tie.awayRubbersWon}
                    </strong>
                  </p>
                  {match.context.lineup ? (
                    <p className="text-slate-700">
                      {match.context.lineup.home.join(" / ")}{" "}
                      <span className="text-slate-400">vs</span>{" "}
                      {match.context.lineup.away.join(" / ")}
                    </p>
                  ) : match.status === "SCHEDULED" ||
                    match.status === "READY" ? (
                    <p className="text-amber-800">
                      Susunan pemain belum diisi panitia.
                    </p>
                  ) : null}
                  {match.status === "CANCELLED" &&
                  match.context.tie.status === "COMPLETED" ? (
                    <p className="text-slate-500">
                      Pemenang beregu sudah ditentukan; partai ini tidak
                      dimainkan.
                    </p>
                  ) : null}
                </div>
              ) : null}
              <div className="grid gap-3 text-xs leading-relaxed text-slate-600">
                <p className="flex items-center gap-2.5">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700"><MapPin aria-hidden="true" className="size-4" /></span>
                  {match.context.court?.name ?? "Lapangan belum ditentukan"}
                </p>
                <p className="flex items-center gap-2.5">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700"><CalendarClock aria-hidden="true" className="size-4" /></span>
                  {match.scheduledAt
                    ? new Date(match.scheduledAt).toLocaleString("id-ID")
                    : "Jam belum dijadwalkan"}
                </p>
              </div>
              <div className="mt-auto border-t border-slate-100 pt-4">
              <Button asChild className="w-full justify-between rounded-xl shadow-sm motion-reduce:transition-none" size="lg">
                <Link href={`/scorer/matches/${match.id}`}>
                  Buka pertandingan
                  <ArrowRight aria-hidden="true" className="size-4 motion-safe:transition-transform motion-safe:group-hover:translate-x-1" />
                </Link>
              </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
