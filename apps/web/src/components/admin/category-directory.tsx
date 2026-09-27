"use client";

import Link from "next/link";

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
  const title = focus === "teams" ? "Teams and pairs" : "Registrations";
  if (!currentCommunityId)
    return (
      <>
        <PageHeading
          eyebrow="Category operations"
          title={title}
          description={`Choose a category to manage ${focus === "teams" ? "confirmed teams, members, seeds, and status" : "player registrations and their supported statuses"}.`}
        />
        <EmptyState
          title="No community selected"
          description="Choose or create a community before managing categories."
        />
      </>
    );
  if (resource.loading)
    return <LoadingState label={`Loading ${title.toLowerCase()}…`} />;
  if (resource.error)
    return <ErrorState description={errorMessage(resource.error)} />;
  return (
    <>
      <PageHeading
        eyebrow="Category operations"
        title={title}
        description={`Choose a category to manage ${focus === "teams" ? "confirmed teams, members, seeds, and status" : "player registrations and their supported statuses"}.`}
      />
      {resource.data?.every((group) => group.categories.length === 0) ? (
        <EmptyState title="No categories available" />
      ) : (
        <div className="space-y-5">
          {resource.data
            ?.filter((group) => group.categories.length > 0)
            .map(({ tournament, categories }) => (
              <Card key={tournament.id}>
                <CardHeader>
                  <CardTitle>{tournament.name}</CardTitle>
                  <CardDescription>
                    {tournament.status.replaceAll("_", " ")}
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {categories.map((category) => (
                    <div
                      key={category.id}
                      className="rounded-xl border border-slate-200 p-4"
                    >
                      <div className="flex justify-between gap-2">
                        <p className="font-semibold">{category.name}</p>
                        <Badge variant="outline">{category.discipline}</Badge>
                      </div>
                      <p className="mt-1 text-sm text-slate-500">
                        {category.confirmedTeams} confirmed teams
                      </p>
                      <Button asChild className="mt-3 w-full" size="sm">
                        <Link
                          href={`/admin/categories/${category.id}?tab=registrations`}
                        >
                          Manage {focus}
                        </Link>
                      </Button>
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
