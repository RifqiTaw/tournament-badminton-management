import { resolveTimeZone } from "@tournament/contracts";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import {
  CategoryBracketSection,
  CategoryStandingsSection,
  ImportedScheduleNote,
} from "@/components/public/category-sections";
import {
  CategoryHeader,
  CategoryOverview,
  GroupsView,
  PublicMatches,
} from "@/components/public/public-views";
import { RealtimeRefreshBoundary } from "@/components/realtime/realtime-refresh-boundary";
import { ApiClientError } from "@/lib/api/client";
import { publicApi } from "@/lib/api/public";
import { createServerApiClient } from "@/lib/api/server";

export const dynamic = "force-dynamic";

/**
 * Score cards patch themselves from the browser on every rally (see PublicMatchFilters),
 * so a full server re-render is only needed for slower changes — results, standings, new
 * fixtures — and is kept to one every few seconds to spare the API rate limit.
 */
const SCHEDULE_REFRESH_GAP_MS = 5000;

export default async function CategoryPage({
  params,
}: {
  params: Promise<{ slug: string; categoryId: string; section?: string[] }>;
}) {
  const { slug, categoryId, section } = await params;
  const active = section?.[0] ?? "matches";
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
    if (category.scheduleSource === "IMPORT" && active === "groups") {
      content = <ImportedScheduleNote />;
    } else if (active === "groups") {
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
      content = <CategoryStandingsSection api={api} category={category} teams={teams} />;
    } else if (active === "matches") {
      const matches = await publicApi.matches(api, categoryId);
      content = (
        <PublicMatches
          matches={matches.data}
          teams={teams}
          courts={tournament.courts}
          slug={slug}
          categories={[category]}
          timezone={resolveTimeZone(tournament.timezone)}
        />
      );
    } else if (active === "bracket") {
      content = (
        <CategoryBracketSection
          api={api}
          category={category}
          teams={teams}
          courts={tournament.courts}
          slug={slug}
          timezone={resolveTimeZone(tournament.timezone)}
        />
      );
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
        throttleMs={SCHEDULE_REFRESH_GAP_MS}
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
