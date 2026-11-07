import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import {
  BracketView,
  CategoryHeader,
  CategoryOverview,
  GroupsView,
  PublicMatches,
  StandingsView,
} from "@/components/public/public-views";
import { RealtimeRefreshBoundary } from "@/components/realtime/realtime-refresh-boundary";
import { ApiClientError } from "@/lib/api/client";
import { publicApi } from "@/lib/api/public";
import { createServerApiClient } from "@/lib/api/server";

export const dynamic = "force-dynamic";

export default async function CategoryPage({
  params,
}: {
  params: Promise<{ slug: string; categoryId: string; section?: string[] }>;
}) {
  const { slug, categoryId, section } = await params;
  const active = section?.[0] ?? "overview";
  if (
    !["overview", "groups", "standings", "matches", "bracket"].includes(
      active,
    ) ||
    (section?.length ?? 0) > 1
  )
    notFound();
  const api = createServerApiClient();
  try {
    const [tournament, category, teamResponse] = await Promise.all([
      publicApi.tournament(api, slug),
      publicApi.category(api, categoryId),
      publicApi.teams(api, categoryId),
    ]);
    if (category.tournamentId !== tournament.id) notFound();
    const teams = teamResponse.data;
    let content: ReactNode;
    if (active === "groups") {
      const [groups, matches] = await Promise.all([
        publicApi.groups(api, categoryId),
        publicApi.matches(api, categoryId),
      ]);
      content = (
        <GroupsView
          groups={groups.data}
          teams={teams}
          matches={matches.data}
          slug={slug}
        />
      );
    } else if (active === "standings") {
      content = (
        <StandingsView
          standings={await publicApi.standings(api, categoryId)}
          teams={teams}
        />
      );
    } else if (active === "matches") {
      const matches = await publicApi.matches(api, categoryId);
      content = (
        <PublicMatches
          matches={matches.data}
          teams={teams}
          courts={tournament.courts}
          slug={slug}
          categories={[category]}
          timezone={tournament.timezone}
        />
      );
    } else if (active === "bracket") {
      let bracket = null;
      try {
        bracket = await publicApi.bracket(api, categoryId);
      } catch (error) {
        if (!(error instanceof ApiClientError && error.status === 404))
          throw error;
      }
      content = <BracketView view={bracket} teams={teams} slug={slug} />;
    } else {
      const stages = await publicApi.stages(api, categoryId);
      content = (
        <CategoryOverview
          category={category}
          teams={teams}
          stages={stages.data}
        />
      );
    }
    return (
      <RealtimeRefreshBoundary
        subscription={{ scope: "CATEGORY", id: categoryId }}
      >
        <CategoryHeader
          tournament={tournament}
          category={category}
          active={active}
        />
        {content}
      </RealtimeRefreshBoundary>
    );
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 404) notFound();
    throw error;
  }
}
