"use client";

import { ArrowUpRight, Trophy } from "lucide-react";
import Link from "next/link";

import { errorMessage } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import { tournamentStatusLabel } from "@/lib/labels";

const STATUS_STYLE: Record<keyof typeof tournamentStatusLabel, string> = {
  DRAFT: "bg-slate-100 text-slate-600 ring-slate-200",
  REGISTRATION_OPEN: "bg-brand-50 text-brand-800 ring-brand-200",
  REGISTRATION_CLOSED: "bg-amber-50 text-amber-800 ring-amber-200",
  IN_PROGRESS: "bg-sky-50 text-sky-800 ring-sky-200",
  COMPLETED: "bg-brand-50 text-brand-800 ring-brand-200",
  CANCELLED: "bg-rose-50 text-rose-800 ring-rose-200",
};

export function TournamentPicker({
  description,
  linkFor,
}: {
  description: string;
  linkFor: (tournamentId: string) => string;
}) {
  const { api, currentCommunityId } = useAuth();
  const resource = useAdminResource(
    () =>
      currentCommunityId
        ? adminApi.tournaments
            .list(api, { communityId: currentCommunityId })
            .then((result) => result.data)
        : Promise.resolve([]),
    [api, currentCommunityId],
  );

  if (!currentCommunityId)
    return (
      <EmptyState
        title="Belum memilih komunitas"
        description="Pilih atau buat komunitas sebelum mengelola turnamen."
      />
    );
  if (resource.loading) return <LoadingState label="Memuat turnamen…" />;
  if (resource.error)
    return <ErrorState description={errorMessage(resource.error)} />;
  if (resource.data?.length === 0)
    return (
      <EmptyState
        title="Belum ada turnamen"
        description="Buat turnamen dulu, lalu buka halaman ini dari detail turnamennya."
      />
    );

  return (
    <Card className="min-w-0 overflow-hidden rounded-3xl shadow-sm">
      <CardHeader className="border-b border-slate-100 bg-gradient-to-br from-brand-50 via-white to-slate-50 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-700">
              <Trophy aria-hidden="true" className="size-5" />
            </span>
            <div>
              <CardTitle>Pilih turnamen</CardTitle>
              <CardDescription className="mt-1 max-w-xl text-xs leading-relaxed">{description}</CardDescription>
            </div>
          </div>
          <Badge variant="outline" className="bg-white">{resource.data?.length ?? 0} turnamen</Badge>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        <Table className="table-fixed">
          <TableHeader className="bg-slate-50/80 text-[11px] uppercase tracking-wider">
            <TableRow className="hover:bg-transparent">
              <TableHead>Turnamen</TableHead>
              <TableHead className="hidden w-40 sm:table-cell">Status</TableHead>
              <TableHead className="w-20 text-right sm:w-32">Aksi</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {resource.data?.map((tournament) => (
              <TableRow key={tournament.id} className="group hover:bg-brand-50/30">
                <TableCell>
                  <div className="flex items-center gap-3">
                    <span aria-hidden="true" className="hidden size-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-400 shadow-sm motion-safe:transition-colors group-hover:border-brand-200 group-hover:text-brand-700 sm:flex">
                      <Trophy className="size-4" />
                    </span>
                    <div className="min-w-0">
                  <p className="break-words font-semibold leading-relaxed text-slate-900">{tournament.name}</p>
                  <p className="mt-1 break-all text-xs text-slate-500">{tournament.slug}</p>
                  <Badge variant="outline" className={`mt-2 gap-1.5 border-0 py-1 ring-1 ring-inset sm:hidden ${STATUS_STYLE[tournament.status]}`}>
                    <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
                    {tournamentStatusLabel[tournament.status]}
                  </Badge>
                    </div>
                  </div>
                </TableCell>
                <TableCell className="hidden sm:table-cell">
                  <Badge variant="outline" className={`gap-1.5 border-0 py-1 ring-1 ring-inset ${STATUS_STYLE[tournament.status]}`}>
                    <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
                    {tournamentStatusLabel[tournament.status]}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  <Button asChild size="sm" variant="outline" className="min-h-10 gap-2 rounded-xl border-brand-200 bg-white text-brand-800 shadow-sm hover:bg-brand-50">
                    <Link
                      href={linkFor(tournament.id)}
                      aria-label={`Buka ${tournament.name}`}
                    >
                      <span className="hidden sm:inline">Buka</span>
                      <ArrowUpRight aria-hidden="true" className="size-4" />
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
