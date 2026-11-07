"use client";

import Link from "next/link";
import { ArrowUpRight, LayoutGrid, Trophy, Users } from "lucide-react";

import { errorMessage } from "@/components/admin/feedback";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeading } from "@/components/page-heading";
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
import { useAdminResource } from "@/hooks/use-admin-resource";
import { adminApi } from "@/lib/api/admin";
import { disciplineLabel, tournamentStatusLabel } from "@/lib/labels";

export function CategoryDirectory({
  focus,
}: {
  focus: "teams" | "registrations";
}) {
  const { api, currentCommunityId } = useAuth();
  const resource = useAdminResource(async () => {
    if (!currentCommunityId) return [];
    const tournaments = await adminApi.tournaments.list(api, {
      communityId: currentCommunityId,
    });
    const categoryGroups = await Promise.all(
      tournaments.data.map(async (tournament) => ({
        tournament,
        categories: (await adminApi.categories.list(api, tournament.id)).data,
      })),
    );
    return categoryGroups;
  }, [api, currentCommunityId]);
  const title = focus === "teams" ? "Tim dan pasangan" : "Pendaftaran";
  const description = `Pilih kategori untuk mengelola ${focus === "teams" ? "tim terkonfirmasi, anggota, unggulan, dan statusnya" : "pendaftaran pemain dan statusnya"}.`;
  if (!currentCommunityId)
    return (
      <>
        <PageHeading
          eyebrow="Operasional kategori"
          title={title}
          description={description}
        />
        <EmptyState
          title="Belum memilih komunitas"
          description="Pilih atau buat komunitas sebelum mengelola kategori."
        />
      </>
    );
  if (resource.loading)
    return <LoadingState label={`Memuat ${title.toLowerCase()}…`} />;
  if (resource.error)
    return <ErrorState description={errorMessage(resource.error)} />;
  return (
    <>
      <PageHeading
        eyebrow="Operasional kategori"
        title={title}
        description={description}
      />
      {resource.data?.every((group) => group.categories.length === 0) ? (
        <EmptyState title="Belum ada kategori" />
      ) : (
        <div className="space-y-5">
          {resource.data
            ?.filter((group) => group.categories.length > 0)
            .map(({ tournament, categories }) => (
              <Card key={tournament.id} className="min-w-0 overflow-hidden rounded-3xl shadow-sm">
                <CardHeader className="border-b border-slate-100 bg-gradient-to-br from-brand-50 via-white to-slate-50 p-5 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-700">
                        <Trophy aria-hidden="true" className="size-5" />
                      </span>
                      <div className="min-w-0">
                        <CardTitle className="break-words leading-snug">{tournament.name}</CardTitle>
                        <CardDescription className="mt-1.5 text-xs">{categories.length} kategori tersedia</CardDescription>
                      </div>
                    </div>
                    <Badge variant={tournament.status === "CANCELLED" ? "destructive" : tournament.status === "IN_PROGRESS" ? "default" : "secondary"}>
                      {tournamentStatusLabel[tournament.status]}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="grid gap-4 bg-slate-50/40 p-4 sm:grid-cols-2 sm:p-6 xl:grid-cols-3">
                  {categories.map((category) => (
                    <div
                      key={category.id}
                      className="group flex min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm motion-safe:transition-all hover:border-brand-200 hover:shadow-md"
                    >
                      <div className="p-4 sm:p-5">
                        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                          <span className="flex size-9 items-center justify-center rounded-xl bg-slate-100 text-slate-500 motion-safe:transition-colors group-hover:bg-brand-50 group-hover:text-brand-700">
                            <LayoutGrid aria-hidden="true" className="size-4" />
                          </span>
                        <Badge variant="outline" className="bg-slate-50 text-xs">
                          {disciplineLabel[category.discipline]}
                        </Badge>
                        </div>
                        <h3 className="break-words font-semibold leading-relaxed text-slate-900">{category.name}</h3>
                        <div className="mt-4 flex items-center gap-3 rounded-xl border border-brand-100 bg-brand-50/50 p-3">
                          <Users aria-hidden="true" className="size-5 shrink-0 text-brand-600" />
                          <div>
                            <p className="text-2xl font-bold leading-none tabular-nums text-brand-900">{category.confirmedTeams}</p>
                            <p className="mt-1 text-xs text-slate-500">Tim terkonfirmasi</p>
                          </div>
                        </div>
                      </div>
                      <div className="mt-auto border-t border-slate-100 p-4 sm:px-5">
                      <Button asChild variant="outline" className="min-h-11 w-full justify-between gap-2 rounded-xl border-brand-200 text-brand-800 hover:bg-brand-50" size="sm">
                        <Link
                          href={`/admin/categories/${category.id}?tab=registrations`}
                        >
                          {focus === "teams"
                            ? "Kelola tim"
                            : "Kelola pendaftaran"}
                          <ArrowUpRight aria-hidden="true" className="size-4 shrink-0" />
                        </Link>
                      </Button>
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            ))}
        </div>
      )}
    </>
  );
}
